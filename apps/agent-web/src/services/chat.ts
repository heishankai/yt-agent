import { getSessionMessages, type SessionMessage } from './sessions';
import { getJobStatus, openReplyStream } from './jobs';

export type ChatMessage = Pick<SessionMessage, 'role' | 'content'> & { key: string };

/**
 * 将数据库记录转换为聊天气泡。
 */
export async function readMessages(id: string): Promise<ChatMessage[]> {
  const rows = await getSessionMessages(id);
  return rows.map(({ id: key, role, content }) => ({ key, role, content }));
}

/**
 * 接收正文预览，连接中断时只查询原任务。
 * @param id 会话 ID。
 * @param job_id 本轮任务 ID。
 * @param signal 停止接收信号。
 * @param preview 更新累计正文。
 */
export function watchReply(id: string, job_id: string, signal: AbortSignal, preview: (text: string) => void) {
  return new Promise<void>((resolve, reject) => {
    let source: EventSource | undefined;
    let timer: number | undefined;
    let text = '';
    let closed = false;

    /**
     * 统一释放连接和定时器。
     */
    function finish(error?: Error) {
      if (closed) return;
      closed = true;
      source?.close();
      window.clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (error) reject(error);
      else resolve();
    }

    const stop = () => finish();
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop);

    /**
     * 轮询仅在断线或需要获取失败原因时启用。
     */
    async function poll() {
      try {
        const res = await getJobStatus(id, job_id);
        if (closed) return;
        if (!res.success || !res.data) return finish(new Error(res.message || '查询失败'));
        const { state, failure_message } = res.data;
        if (state === 'completed' || state === 'unknown') return finish();
        if (state === 'failed') return finish(new Error(failure_message || '回复失败'));
        timer = window.setTimeout(poll, 1000);
      } catch (error) {
        // 已清理的任务仍可通过历史记录读取最终回复。
        const status = (error as { response?: { status?: number } })?.response?.status;
        finish(status === 404 ? undefined : new Error('无法查询任务，请重新加载聊天记录'));
      }
    }

    /**
     * 关闭 SSE，防止浏览器重连和轮询同时进行。
     */
    function fallback() {
      if (closed || !source) return;
      source.close();
      source = undefined;
      void poll();
    }

    try {
      source = openReplyStream(id, job_id);
    } catch {
      void poll();
      return;
    }

    /**
     * 任务重试时，清空上一次尝试的预览。
     */
    function receive(event: MessageEvent) {
      if (closed || !source) return;
      try {
        if (event.type === 'reset') {
          text = '';
          return preview(text);
        }
        const { delta, state } = JSON.parse(event.data);
        if (event.type === 'delta' && typeof delta === 'string') {
          text += delta;
          return preview(text);
        }
        if (state === 'completed' || state === 'unknown') return finish();
        if (state === 'failed' || !state) fallback();
      } catch {
        fallback();
      }
    }

    source.addEventListener('delta', receive);
    source.addEventListener('reset', receive);
    source.addEventListener('state', receive);
    source.onerror = fallback;
  });
}
