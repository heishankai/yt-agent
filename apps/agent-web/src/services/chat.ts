import type { PlanStep, ToolProgress } from '@yt-agent/types';
import { getSessionMessages, type SessionMessage } from './sessions';
import { getJobStatus, openReplyStream } from './jobs';
import { attachmentCards } from './attachments';
import { isNotFound } from '@/utils/request';

const terminalStates = new Set(['completed', 'cancelled', 'unknown']);

export type ChatMessage = Pick<SessionMessage, 'role' | 'content' | 'execution' | 'reference_name'> & {
  key: string;
  attachments?: ReturnType<typeof attachmentCards>;
};

/**
 * 将数据库记录转换为聊天气泡。
 */
export async function readMessages(id: string) {
  const rows = await getSessionMessages(id);
  const messages: ChatMessage[] = [];
  for (const { id: key, role, content, attachments, reference_name, execution, run } of rows) {
    messages.push({
      key,
      role,
      content,
      reference_name,
      attachments: attachmentCards(attachments ?? [], id, key),
      execution: role === 'assistant' ? (execution ?? null) : null,
    });
    // 生成在首段正文之前中断时，执行记录挂在提问上。
    if (role === 'user' && execution && !run) {
      messages.push({ key: key + '-execution', role: 'assistant', content: '', execution });
    }
  }
  return { messages, run: rows.at(-1)?.run, usage: rows.findLast((row) => row.usage)?.usage };
}

/**
 * 接收正文、计划和工具进度，连接中断时只查询原任务。
 * @param id 会话 ID。
 * @param job_id 本轮任务 ID。
 * @param signal 停止接收信号。
 * @param preview 更新累计正文，工具状态和计划只在有变化时传递。
 */
export function watchReply(
  id: string,
  job_id: string,
  signal: AbortSignal,
  preview: (text: string, tools?: ToolProgress[], plan?: PlanStep[]) => void,
) {
  return new Promise<void | Error>((resolve, reject) => {
    const calls = new Map<string, ToolProgress>();
    let source: EventSource | undefined;
    let timer: number | undefined;
    let text = '';
    let closed = false;

    /**
     * 统一释放连接和定时器。
     */
    function finish(outcome?: { error: unknown } | { failure: Error }) {
      if (closed) return;
      closed = true;
      source?.close();
      window.clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      // 任务失败仍要读取已保存的执行过程。查询出错则保留当前预览。
      if (outcome && 'error' in outcome) reject(outcome.error);
      else resolve(outcome?.failure);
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
        if (!res.data) return finish({ error: new Error('查询任务失败') });
        const { state, failure_message } = res.data;
        if (terminalStates.has(state)) return finish();
        if (state === 'failed') return finish({ failure: new Error(failure_message || '回复失败') });
        timer = window.setTimeout(poll, 1000);
      } catch (error) {
        // 已清理的任务仍可通过历史记录读取最终回复。
        finish(isNotFound(error) ? undefined : { error });
      }
    }

    /**
     * 关闭 SSE，防止浏览器重连和轮询同时进行。
     */
    function fallback() {
      if (closed || !source) return;
      source.close();
      source = undefined;
      preview(text, [], []);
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
          calls.clear();
          return preview(text, [], []);
        }
        const { delta, tools, state, plan } = JSON.parse(event.data);
        if (event.type === 'delta' && typeof delta === 'string') {
          text += delta;
          // 按调用 ID 原位更新，同一工具并行调用时各自独立。
          for (const tool of tools ?? []) calls.set(tool.tool_call_id, tool);
          return preview(text, tools ? [...calls.values()] : undefined, plan);
        }
        if (terminalStates.has(state)) return finish();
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
