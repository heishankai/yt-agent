import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { modelConfig } from '@yt-agent/config';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPiSession, type PiSessionSnapshot } from './index.js';

// runPromptWithSession()
//     │
//     └── withPiSession()     创建或恢复 Pi 会话
//           │
//           ├── writePiConfig()  写入模型配置
//           │
//           ├── sendPrompt()     发送问题，接收流式回复
//           │
//           ├── buildResult()    组装本轮结果
//           │     └── readReply()  校验并获取完整回复
//           │
//           └── 释放会话，清理临时目录

/**
 * 接收 Pi 当前事件新增的正文片段。
 */
type OnTextDelta = (delta: string) => void;

/**
 * 一轮对话结束后，Worker 用于保存消息和恢复会话的数据。
 */
interface PromptResult {
  // 用于保存助手消息的完整正文。
  text: string;
  // 用户提问对应的 Pi 节点 ID，写入用户消息的 pi_entry_id。
  user_entry_id: string;
  // 最终回复对应的 Pi 节点 ID，写入助手消息的 pi_entry_id。
  assistant_entry_id: string;
  // 含历史节点和本轮新增节点的完整会话快照。
  snapshot: PiSessionSnapshot;
}

/**
 * 在独立会话中提问，适用于只需要最终正文的调用方。
 * @param prompt 用户本次提交的问题。
 * @returns 去掉首尾空白的助手回复。
 * @throws 提问为空、模型调用失败或回复无效时抛出错误。
 */
export async function runPrompt(prompt: string): Promise<string> {
  const { text } = await runPromptWithSession(prompt);
  return text;
}

/**
 * 运行一轮对话，返回完整回复和可供下次续聊的快照。
 * @param prompt 用户本轮提问。
 * @param previous 上次保存的快照，首次提问时省略。
 * @param onTextDelta 每生成一段新的正文就调用一次。
 * @param signal Worker 失去会话执行权时中止生成。
 * @returns 回复正文、提问和回复的 Pi 节点 ID，以及更新后的会话快照。
 * @throws 提问为空、模型配置或调用失败、回复无效或会话节点缺失时抛出错误。
 */
export async function runPromptWithSession(
  prompt: string,
  previous?: PiSessionSnapshot,
  onTextDelta?: OnTextDelta,
  signal?: AbortSignal,
): Promise<PromptResult> {
  if (!prompt.trim()) throw new Error('prompt 不能为空');

  return withPiSession(previous, async (session) => {
    const start = session.sessionManager.getEntryCount();
    await sendPrompt(session, prompt, onTextDelta, signal);

    const text = readReply(session);
    const snapshot = readSnapshot(session.sessionManager);
    return { text, ...getTurnIds(snapshot, start), snapshot };
  });
}

/**
 * 向 Pi 发送提问，按需转发流式正文。
 * @param session 已创建或恢复的 Pi 会话。
 * @param prompt 本轮提交给模型的问题。
 * @param onTextDelta 可选的正文回调。一次回复可能触发多次。
 * @param signal 可选的外部取消信号。
 * @returns 本轮处理结束时完成的 Promise。
 */
async function sendPrompt(
  session: AgentSession,
  prompt: string,
  onTextDelta?: OnTextDelta,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const abort = () => {
    // 取消后由 Worker 校验租约，即使供应商忽略中止也不会写入过期结果。
    void session.abort().catch(() => undefined);
  };
  signal?.addEventListener('abort', abort, { once: true });
  const unsubscribe =
    onTextDelta &&
    session.subscribe((event) => {
      if (signal?.aborted || event.type !== 'message_update') return;
      const update = event.assistantMessageEvent;
      if (update.type === 'text_delta' && update.delta) onTextDelta(update.delta);
    });

  try {
    await session.prompt(prompt);
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', abort);
    unsubscribe?.();
  }
}

/**
 * 校验本轮助手消息并读取最终正文。
 * @param session 已完成本轮提问的 Pi 会话。
 * @returns 去掉首尾空白的最终回复。
 * @throws 缺少助手消息、生成报错或中断、正文为空时抛出错误。
 */
function readReply(session: AgentSession): string {
  const reply = session.messages.at(-1);
  if (reply?.role !== 'assistant') throw new Error('模型未返回助手消息');
  if (reply.stopReason === 'error' || reply.stopReason === 'aborted') {
    throw new Error(reply.errorMessage || '模型调用未正常完成');
  }

  const text = session.getLastAssistantText()?.trim();
  if (!text) throw new Error('模型返回了空文本');
  return text;
}

/**
 * 读取 Pi 会话快照，供 Worker 保存并在下一轮恢复。
 * @param manager 当前会话的节点管理器。
 * @returns 会话头、按写入顺序排列的全部节点，以及当前续聊位置。
 * @throws 缺少会话头时抛出错误。
 */
function readSnapshot(manager: AgentSession['sessionManager']): PiSessionSnapshot {
  const header = manager.getHeader();
  if (!header) throw new Error('Pi 会话缺少会话头');

  return { header, entries: manager.getEntries(), leaf_entry_id: manager.getLeafId() };
}

/**
 * 在当前对话路径中定位本轮提问和最终回复。
 * @param snapshot 本轮结束后的完整 Pi 快照。
 * @param start 发送提问前的节点总数，也是本轮第一个新增节点在 entries 中的下标。
 * @returns 本轮第一条用户消息和最后一条助手消息的 Pi 节点 ID。
 * @throws 当前路径的新增节点中缺少用户消息或助手消息时抛出错误。
 */
function getTurnIds(snapshot: PiSessionSnapshot, start: number) {
  let cursor = snapshot.leaf_entry_id;
  let user_entry_id: string | undefined;
  let assistant_entry_id: string | undefined;

  // 从续聊位置沿 parentId 回溯，跳过其他路径上的节点。
  for (const entry of snapshot.entries.slice(start).reverse()) {
    if (entry.id !== cursor) continue;
    cursor = entry.parentId;
    if (entry.type !== 'message') continue;

    // 一轮可能包含多次工具调用。倒序遇到的第一条助手消息才是最终回复。
    if (entry.message.role === 'assistant') assistant_entry_id ??= entry.id;
    if (entry.message.role === 'user') user_entry_id = entry.id;
  }

  if (!user_entry_id || !assistant_entry_id) throw new Error('Pi 本轮缺少提问或回复节点');
  return { user_entry_id, assistant_entry_id };
}

/**
 * 创建或恢复 Pi 会话，回调结束后释放会话并清理临时目录。
 * @param previous 上次保存的快照。传入 undefined 时创建空会话。
 * @param run 使用本轮会话执行提问并读取结果的异步函数。
 * @returns 回调生成的本轮对话结果。
 * @throws Pi 选中的模型与配置不符或回调执行失败时抛出错误。
 */
async function withPiSession(
  previous: PiSessionSnapshot | undefined,
  run: (session: AgentSession) => Promise<PromptResult>,
): Promise<PromptResult> {
  const config = modelConfig();
  const cwd = await mkdtemp(join(tmpdir(), 'yt-pi-prompt-'));
  const agentDir = join(cwd, 'agent');

  try {
    await writePiConfig(agentDir, config);
    const session = await createPiSession(cwd, agentDir, previous);
    try {
      if (session.model?.provider !== 'dashscope' || session.model.id !== config.modelId) {
        throw new Error(`Pi 未选中配置的模型：${config.modelId}`);
      }
      // 等回调读完快照再进入 finally，避免提前释放会话。
      return await run(session);
    } finally {
      session.dispose();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/**
 * 为本轮会话写入 models.json 和 settings.json。
 * @param agentDir 本轮临时工作目录下待创建的 Pi 配置目录。
 * @param config 模型服务地址和模型 ID，由 modelConfig() 读取。
 * @returns 两份配置文件都写入成功时完成的 Promise。
 * @throws 创建目录或写入配置文件失败时抛出错误。
 */
async function writePiConfig(agentDir: string, { baseUrl, modelId }: ReturnType<typeof modelConfig>): Promise<void> {
  const dashscope = {
    baseUrl,
    api: 'openai-completions',
    // Pi 在运行时解析环境变量，配置文件只保存变量名。
    apiKey: '$API_KEY',
    models: [{ id: modelId }],
  };
  const settings = { defaultProvider: 'dashscope', defaultModel: modelId };

  await mkdir(agentDir);
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { dashscope } }));
  await writeFile(join(agentDir, 'settings.json'), JSON.stringify(settings));
}
