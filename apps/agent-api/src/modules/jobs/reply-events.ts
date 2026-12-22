import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { replyChannel, type ReplyDelta } from '@yt-agent/queue';
import type { ReplySubscriber } from './reply-subscriber';

const STATE_INTERVAL_MS = 1000;
const HEARTBEAT_MS = 15_000;
const terminalStates = new Set(['completed', 'failed', 'unknown']);

/**
 * 每个页面独立检查片段顺序。新一轮尝试清空旧预览，缺少前文时等待数据库中的完整回复。
 * @param send 写入当前页面的 SSE 帧。
 * @returns 接收 Redis 正文片段的回调。
 */
function orderedPreview(send: (frame: string) => void) {
  let attempt = 0;
  let expected = 0;

  return (packet: ReplyDelta) => {
    if (packet.attempt < attempt) return;
    if (packet.attempt > attempt) {
      if (attempt) send('event: reset\ndata: {}\n\n');
      attempt = packet.attempt;
      expected = 0;
    }
    if (packet.seq !== expected) return;
    expected++;
    send(`event: delta\ndata: ${JSON.stringify({ delta: packet.delta })}\n\n`);
  };
}

/**
 * 将实时预览和 BullMQ 状态合并成一条 SSE 响应。
 * @param subscriber 当前 API 进程共享的订阅连接。
 * @param reply_message_id 服务端分配的回复 ID。
 * @param readState 只查询 BullMQ 状态，避免重复传输问题和回复正文。
 * @returns 浏览器断开后自动释放监听的事件流。
 */
export function replyEvents(subscriber: ReplySubscriber, reply_message_id: string, readState: () => Promise<string>) {
  const output = new PassThrough();
  const controller = new AbortController();
  let lastWrite = Date.now();

  /**
   * 慢客户端积压时关闭预览，浏览器改用普通查询。
   * @param frame 已编码的 SSE 文本。
   */
  function send(frame: string) {
    if (!output.writable) return;
    if (!output.write(frame)) output.end();
    lastWrite = Date.now();
  }

  const subscription = subscriber.listen(replyChannel(reply_message_id), orderedPreview(send));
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
