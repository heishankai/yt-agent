import { contentText } from '@earendil-works/pi-ai';
import type { AgentSession, SessionStats } from '@earendil-works/pi-coding-agent';
import type { ExecutionStatus, MemoryChange, PlanStep } from '@yt-agent/types';
import { planTool } from './tools/plan.js';
import { preparePrompt } from './prompts/attachments.js';
import type { TurnSandbox } from './sandbox/fc.js';
import { withPiSession, type PiSessionOptions, type PiSessionSnapshot } from './session.js';

interface PromptOptions extends PiSessionOptions {
  onCompaction?: (status: ExecutionStatus) => void;
  onPlan?: (plan: PlanStep[]) => void;
  onTextDelta?: (delta: string) => void;
}

/** Worker 用本轮的 Pi 节点 ID 关联消息，用完整快照恢复会话。 */
interface PromptResult {
  memory?: MemoryChange;
  text: string;
  cancelled: boolean;
  user_entry_id: string;
  assistant_entry_id: string;
  snapshot: PiSessionSnapshot;
  usage: ReturnType<typeof readUsage>;
}

/** 独立提问只返回正文，中止时不返回部分结果。 */
export async function runPrompt(prompt: string, options: Pick<PromptOptions, 'provider' | 'signal'> = {}) {
  const { text } = await runPromptWithSession(prompt, options);
  options.signal?.throwIfAborted();
  return text;
}

/** 按本轮选定的模型续聊，保留原有会话上下文。 */
export async function runPromptWithSession(prompt: string, options: PromptOptions = {}): Promise<PromptResult> {
  if (!prompt.trim()) throw new Error('prompt 不能为空');

  return withPiSession(options, async (session, turn, memory) => {
    if (memory) memory.prompt = prompt;
    const previousLeaf = session.sessionManager.getLeafId();
    const before = session.getSessionStats().tokens;
    const { text, cancelled, model_id } = await sendPrompt(session, prompt, options, turn);

    return {
      text,
      cancelled,
      ...(!cancelled && memory?.change && { memory: memory.change }),
      ...readTurn(session.sessionManager, previousLeaf),
      usage: readUsage(session, before, model_id),
    };
  });
}

async function sendPrompt(session: AgentSession, prompt: string, options: PromptOptions, turn?: TurnSandbox) {
  const { signal, onTextDelta } = options;
  const abort = () => void session.abort().catch(() => undefined);
  const unsubscribe = subscribe(session, options, turn);
  try {
    const { text, images } = await preparePrompt(prompt, session.model, options);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    await session.prompt(text, { images });
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    unsubscribe?.();
  }

  const reply = readReply(session, signal);
  if (!reply.cancelled && turn?.reports.length) onTextDelta?.(reply.text);
  return reply;
}

/** 只转发正文和执行进度，不公开压缩摘要。已有交付报表时，等 Pi 用成品预览替换模型正文后再一次性发送。 */
function subscribe(
  session: AgentSession,
  { signal, onTextDelta, onTool, onPlan, onCompaction }: PromptOptions,
  turn?: TurnSandbox,
) {
  if (!onTextDelta && !onTool && !onPlan && !onCompaction) return;

  let retry = 0;
  return session.subscribe((event) => {
    // 停止生成时 Pi 仍会发出压缩结束事件，以它为准收起运行状态。
    if (signal?.aborted && event.type !== 'compaction_end') return;
    if (event.type === 'message_update') {
      const update = event.assistantMessageEvent;
      if (update.type === 'text_delta' && update.delta && !turn?.reports.length) onTextDelta?.(update.delta);
      return;
    }
    if (event.type === 'compaction_start' || event.type === 'compaction_end') {
      if (event.reason === 'manual') return;
      if (event.type === 'compaction_start') onCompaction?.('running');
      else onCompaction?.(event.aborted ? 'cancelled' : event.result ? 'completed' : 'failed');
      return;
    }
    if (event.type === 'auto_retry_start' || event.type === 'auto_retry_end') {
      if (event.type === 'auto_retry_start' && event.attempt === 1) retry++;
      onTool?.({
        tool_call_id: `pi:retry:${retry}`,
        label: `重试模型请求（第 ${event.attempt} 次）`,
        status: event.type === 'auto_retry_start' ? 'running' : event.success ? 'completed' : 'failed',
      });
      return;
    }
    if (event.type !== 'tool_execution_start' && event.type !== 'tool_execution_end') return;
    if (event.toolName === 'save_memory') return;
    if (event.toolName === planTool.name) {
      if (event.type === 'tool_execution_end' && !event.isError) onPlan?.(event.result.details.plan);
      return;
    }
    onTool?.({
      tool_call_id: event.toolCallId,
      label: session.getToolDefinition(event.toolName)?.label ?? event.toolName,
      status: event.type === 'tool_execution_start' ? 'running' : event.isError ? 'failed' : 'completed',
    });
  });
}

/** getLastAssistantText 在中断时可能回溯到上一轮，这里只接受末条消息。 */
function readReply(session: AgentSession, signal?: AbortSignal) {
  const reply = session.messages.at(-1);
  if (reply?.role !== 'assistant') {
    signal?.throwIfAborted();
    throw new Error('模型未返回助手消息');
  }

  const { content, stopReason, model, errorMessage } = reply;
  const text = contentText(content, '').trim();
  if (stopReason === 'aborted' && signal?.aborted && text) {
    return { text, cancelled: true, model_id: model };
  }
  if (stopReason === 'error' || stopReason === 'aborted') {
    signal?.throwIfAborted();
    throw new Error(errorMessage || '模型调用未正常完成');
  }
  if (!text) throw new Error('模型返回了空文本');
  return { text, cancelled: false, model_id: model };
}

/** 仅在当前路径的新增节点中关联消息，快照仍按写入顺序保留所有节点。 */
function readTurn(manager: AgentSession['sessionManager'], previousLeaf: string | null) {
  const header = manager.getHeader();
  if (!header) throw new Error('Pi 会话缺少会话头');

  const branch = manager.getBranch();
  const previousIndex = previousLeaf ? branch.findLastIndex((entry) => entry.id === previousLeaf) : -1;
  if (previousLeaf && previousIndex === -1) throw new Error('Pi 当前路径缺少上一轮节点');

  const turn = branch.slice(previousIndex + 1);
  const user = turn.find((entry) => entry.type === 'message' && entry.message.role === 'user');
  const assistant = turn.findLast((entry) => entry.type === 'message' && entry.message.role === 'assistant');
  if (!user || !assistant) throw new Error('Pi 本轮缺少提问或回复节点');

  return {
    user_entry_id: user.id,
    assistant_entry_id: assistant.id,
    snapshot: { header, entries: manager.getEntries(), leaf_entry_id: manager.getLeafId() },
  };
}

/** Pi 累计值包含摘要等额外调用。只取本轮增量，上下文占用则取最新快照。 */
function readUsage(session: AgentSession, before: SessionStats['tokens'], model_id: string) {
  const { tokens, contextUsage } = session.getSessionStats();
  return {
    model_id,
    input_tokens: tokens.input - before.input,
    output_tokens: tokens.output - before.output,
    cache_read_tokens: tokens.cacheRead - before.cacheRead,
    cache_write_tokens: tokens.cacheWrite - before.cacheWrite,
    auto_compaction: session.autoCompactionEnabled,
    context_tokens: contextUsage?.tokens ?? null,
    context_window: contextUsage?.contextWindow ?? null,
  };
}
