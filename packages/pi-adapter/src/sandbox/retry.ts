import { setTimeout as delay } from 'node:timers/promises';

/**
 * 仅对可安全重放的传输操作做两次短暂退避。未知错误、权限错误和取消立即上抛。
 * @param request 只读请求或固定路径、固定内容的幂等写入。
 * @param signal 本轮取消信号。
 * @returns 成功响应。
 */
export async function retryTransfer<T>(request: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (const wait of [200, 600, 0]) {
    signal?.throwIfAborted();
    try {
      return await request();
    } catch (error) {
      signal?.throwIfAborted();
      const failure = error as { code?: string; status?: number; statusCode?: number; cause?: { code?: string } };
      const status = failure?.status ?? failure?.statusCode;
      const code = failure?.code ?? failure?.cause?.code;
      const temporary = status
        ? [408, 429, 500, 502, 503, 504].includes(status)
        : ['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(
            code ?? '',
          );
      if (!wait || !temporary) throw error;
      await delay(wait, undefined, { signal });
    }
  }
  throw new Error('文件传输重试次数已用尽');
}
