import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { redisConfig } from '@yt-agent/config';
import { replyChannel, replyPreviewKey, type ReplyDelta, type ReplyUpdate } from '@yt-agent/queue';
import { Redis } from 'ioredis';

const BATCH_MS = 50;
const BATCH_CHARS = 2048;
const MAX_BUFFER_CHARS = 65_536;
const MAX_BUFFER_TOOLS = 256;
const PREVIEW_TTL_SECONDS = 600;

@Injectable()
export class ReplyPublisher implements OnModuleDestroy {
  private readonly logger = new Logger(ReplyPublisher.name);
  // 预览连接单独设置超时，断线时不积压过时的正文。
  private readonly redis = new Redis({
    ...redisConfig(),
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
    commandTimeout: 1000,
  }).on('error', () => this.logger.warn('实时回复连接异常，仍会保存完整回复'));

  /**
   * 每个 Worker 进程复用发布连接，每次执行只创建独立的缓冲区。
   * @param reply_message_id 助手消息 ID。
   * @param attempt 当前执行次数。
   * @returns 本轮的预览回调和结束方法。
   */
  open(reply_message_id: string, attempt: number) {
    const channel = replyChannel(reply_message_id);
    const key = replyPreviewKey(reply_message_id, attempt);
    const stream = createReplyStream(attempt, async (packet) => {
      const raw = JSON.stringify(packet);
      // 缓存和发布同时生效。进程意外退出时由 TTL 回收。
      await this.redis.multi().rpush(key, raw).expire(key, PREVIEW_TTL_SECONDS).publish(channel, raw).exec();
    });
    return {
      write: stream.write,
      close: async () => {
        await stream.flush();
        await this.redis.del(key).catch(() => this.logger.warn('预览清理失败，等待自动过期'));
      },
    };
  }

  /**
   * 关闭本进程的发布连接。
   */
  onModuleDestroy() {
    this.redis.disconnect();
  }
}

/**
 * 首段立即发送，后续按时间或长度合并。发送慢时只保留一份有限大小的待发正文。
 * @param attempt BullMQ 当前执行次数。
 * @param publish 保存并广播一份增量。
 * @returns write 接收 Pi 正文和工具进度，flush 等待本轮最后一批发完。
 */
export function createReplyStream(attempt: number, publish: (packet: ReplyDelta) => Promise<void>) {
  let seq = 0;
  let buffer: ReplyDelta | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let stopped = false;

  /**
   * 串行发送已到期的批次。发送期间收到的文字仍写入同一个有界缓冲区。
   * @returns 当前待发批次全部处理完毕后结束。
   */
  async function drain(): Promise<void> {
    try {
      while (buffer && !timer) {
        const packet = buffer;
        buffer = undefined;
        await publish(packet);
      }
    } catch {
      // 缺失一段后就无法拼出完整预览，等待浏览器读取最终记录。
      stopped = true;
      buffer = undefined;
      Logger.warn('实时片段发布失败，等待完整回复', 'ReplyStream');
    } finally {
      pending = undefined;
    }
  }

  /**
   * 取消本批等待时间。上一次发布未结束时，由同一个发送循环接手剩余正文。
   * @returns 首段、定时批次和任务结束时共用的发送结果。
   */
  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (buffer && !pending) pending = drain();
    return pending ?? Promise.resolve();
  }

  /** 首段和工具进度立即发送，连续正文按时间或大小合并。 */
  function write(update: ReplyUpdate): void {
    if (!update || stopped) return;
    buffer ??= { attempt, seq: seq++, delta: '' };
    if (typeof update === 'string') buffer.delta += update;
    else if ('plan' in update) buffer.plan = update.plan;
    else if ('compaction' in update) buffer.compaction = update.compaction;
    else (buffer.tools ??= []).push(update);

    if (buffer.delta.length > MAX_BUFFER_CHARS || (buffer.tools?.length ?? 0) > MAX_BUFFER_TOOLS) {
      stopped = true;
      buffer = undefined;
      clearTimeout(timer);
      return;
    }

    if (buffer.seq === 0 || typeof update !== 'string' || buffer.delta.length >= BATCH_CHARS) void flush();
    else timer ??= setTimeout(flush, BATCH_MS);
  }

  return { write, flush };
}
