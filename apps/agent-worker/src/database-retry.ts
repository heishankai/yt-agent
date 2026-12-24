import { setTimeout as delay } from 'node:timers/promises';
import { DB_RETRY } from '@yt-agent/queue';

// 只在数据库操作边界判断。模型的网络错误也可能带有相同的错误码。
const transientCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  '08000',
  '08001',
  '08003',
  '08006',
  '08007',
  '53300',
  '57P01',
  '57P02',
  '57P03',
  '40001',
  '40P01',
]);

function isTransient(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('code' in error && transientCodes.has(String(error.code))) return true;
  // pg 在连接意外关闭时可能只返回普通 Error。
  return error.message === 'Connection terminated unexpectedly' || error.message === 'Connection terminated';
}

/** 只有生成前的临时数据库异常可以交回 BullMQ 重试整轮。 */
export class RetryableDatabaseError extends Error {}

export function rethrowPreparationError(error: unknown): never {
  if (isTransient(error)) throw new RetryableDatabaseError('数据库暂时不可用', { cause: error });
  throw error;
}

/** 复用内存中的模型结果，每次等待前已退出上一笔事务。 */
export async function retrySave(save: (retry: boolean) => Promise<void>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await save(attempt > 0);
    } catch (error) {
      if (!isTransient(error) || attempt + 1 >= DB_RETRY.attempts) throw error;
      await delay(DB_RETRY.backoff.delay * 2 ** attempt);
    }
  }
}
