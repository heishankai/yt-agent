import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { replyChannel, type ReplyDelta, type ToolProgress } from '@yt-agent/queue';
import { parseDelta, type ReplySubscriber } from './reply-subscriber';

const STATE_INTERVAL_MS = 1000;
const HEARTBEAT_MS = 15_000;
const terminalStates = new Set(['completed', 'cancelled', 'failed', 'unknown']);

/**
 * 每个页面独立检查片段顺序。新一轮尝试清空旧预览，缺少前文时等待数据库中的完整回复。
 * @param send 写入当前页面的 SSE 帧。
 * @returns 接收 Redis 预览片段的回调。
 */
function orderedPreview(send: (frame: string) => void) {
  let attempt = 0;
  let expected = 0;

  return (packets: ReplyDelta[]) => {
    let delta = '';
    let plan: ReplyDelta['plan'];
    let compaction: ReplyDelta['compaction'];
    const tools: ToolProgress[] = [];
    for (const packet of packets) {
      if (packet.attempt < attempt) continue;
      if (packet.attempt > attempt) {
        if (attempt) send('event: reset\ndata: {}\n\n');
        attempt = packet.attempt;
        expected = 0;
        delta = '';
        tools.length = 0;
        plan = undefined;
        compaction = undefined;
      }
      if (packet.seq !== expected) continue;
      expected++;
      delta += packet.delta;
      if (packet.plan) plan = packet.plan;
      if (packet.compaction) compaction = packet.compaction;
      if (packet.tools) tools.push(...packet.tools);
    }
    if (delta || tools.length || plan || compaction) {
      const data = { delta, tools: tools.length ? tools : undefined, plan, compaction };
      send(`event: delta\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };
}

/**
 * 将实时预览和 BullMQ 状态合并成一条 SSE 响应。
 * @param subscriber 当前 API 进程共享的订阅连接。
 * @param reply_message_id 服务端分配的回复 ID。
 * @param readState 查询 BullMQ 任务状态。
 * @param readPreview 订阅就绪后读取当前执行已生成的片段。
 * @returns 浏览器断开后自动释放监听的事件流。
 */
export function replyEvents(
  subscriber: ReplySubscriber,
  reply_message_id: string,
  readState: () => Promise<string>,
  readPreview: () => Promise<string[]>,
) {
  const output = new PassThrough();
  const controller = new AbortController();
  let lastWrite = Date.now();
  let pending: ReplyDelta[] | undefined = [];

  /**
   * 慢客户端积压时关闭预览，浏览器改用普通查询。
   * @param frame 已编码的 SSE 文本。
   */
  function send(frame: string) {
    if (!output.writable) return;
    if (!output.write(frame) && !pending) output.end();
    lastWrite = Date.now();
  }

  // 先订阅再读缓存。读取期间收到的实时片段与缓存一起按序号去重。
  const preview = orderedPreview(send);
  const subscription = subscriber.listen(replyChannel(reply_message_id), (packet) => {
    if (pending) pending.push(packet);
    else preview([packet]);
  });
  output.once('close', () => {
    controller.abort();
    subscription.close();
  });

  /**
   * 订阅确认后立即检查任务，覆盖模型抢先完成的情况。之后只发送变化的状态和空闲心跳。
   * @returns 任务结束或页面断开时停止查询。
   */
  async function watchState() {
    await subscription.ready;
    const saved = await readPreview();
    if (!output.writable) return;
    const packets = saved.map(parseDelta).filter((packet) => packet !== undefined);
    preview(packets.concat(pending ?? []));
    // 长回复的首帧可能超过缓冲区，等页面读完再切换到实时推送。
    if (output.writableNeedDrain) {
      pending = [];
      await once(output, 'drain', { signal: controller.signal });
      preview(pending);
    }
    pending = undefined;
    let previous = '';
    while (output.writable) {
      const state = await readState();
      if (!output.writable) return;
      if (state !== previous) {
        send(`event: state\ndata: ${JSON.stringify({ state })}\n\n`);
        previous = state;
      }
      if (terminalStates.has(state)) return;
      if (Date.now() - lastWrite >= HEARTBEAT_MS) send(': heartbeat\n\n');
      await delay(STATE_INTERVAL_MS, undefined, { signal: controller.signal });
    }
  }

  // 订阅失败或查询异常时也结束响应，让页面切回原有查询接口。
  const end = () => output.end();
  void watchState().then(end, end);
  return output;
}
