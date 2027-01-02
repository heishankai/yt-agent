import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { modelConfig, type ModelProvider } from '@yt-agent/config';
import type { PersonalMemory, ToolProgress } from '@yt-agent/types';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type SessionEntry,
  type SessionHeader,
  type AgentSession,
} from '@earendil-works/pi-coding-agent';
import { sandboxInstructions, systemPrompt, turnContext } from './prompts/index.js';
import type { InputFile } from './sandbox/inputs.js';
import { TurnSandbox, type SandboxOptions } from './sandbox/fc.js';
import type { TurnMemory } from './tools/memory.js';
import { sessionTools } from './tools/index.js';
import { webSearchExtension } from './web-search.js';

/** PostgreSQL 恢复 Pi 会话时需要的原生记录和续聊位置。 */
export interface PiSessionSnapshot {
  header: SessionHeader;
  entries: SessionEntry[];
  leaf_entry_id: string | null;
}

// Pi 构建模型上下文时会跳过 aborted。续聊时只带上用户看到的部分正文，
// 不重放中断的工具调用或推理内容，数据库中的原始节点保留中断原因。
function restoreEntry(entry: SessionEntry): SessionEntry {
  if (entry.type !== 'message' || entry.message.role !== 'assistant' || entry.message.stopReason !== 'aborted') {
    return entry;
  }
  const content = entry.message.content.filter((part) => part.type === 'text');
  if (!content.length) return entry;
  const message = { ...entry.message, content, stopReason: 'stop' as const };
  delete message.errorMessage;
  return { ...entry, message };
}

type ModelConfig = ReturnType<typeof modelConfig>;

/** OpenAI 复用 Pi 内置模型，百炼通过兼容接口注册到本轮运行时。 */
function resolveModel(runtime: ModelRuntime, { piProvider, baseUrl, modelId, web_search }: ModelConfig) {
  if (piProvider === 'dashscope') {
    runtime.registerProvider(piProvider, {
      baseUrl,
      api: web_search ? 'openai-responses' : 'openai-completions',
      apiKey: '$API_KEY',
      // 沿用 Pi 读取 models.json 时为自定义模型补齐的默认值。
      models: [
        {
          id: modelId,
          name: modelId,
          reasoning: false,
          input: ['text', 'image'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: 16_384,
        },
      ],
    });
  } else if (runtime.getModel(piProvider, modelId)?.baseUrl !== baseUrl) {
    runtime.registerProvider(piProvider, { baseUrl });
  }

  const model = runtime.getModel(piProvider, modelId);
  if (!model || model.baseUrl !== baseUrl) throw new Error(`Pi 未选中配置的模型：${modelId}`);
  return model;
}

/** 恢复会话并指定本轮模型。调用方负责释放会话和模型运行时。 */
export async function createPiSession(
  cwd: string,
  agentDir: string,
  snapshot?: PiSessionSnapshot,
  config?: ModelConfig,
  sandbox?: TurnSandbox,
  onTool?: (tool: ToolProgress) => void,
  memory?: TurnMemory,
) {
  const manager = snapshot
    ? SessionManager.inMemory(cwd, undefined, [snapshot.header, ...snapshot.entries.map(restoreEntry)])
    : SessionManager.inMemory(cwd);

  if (snapshot) {
    if (snapshot.leaf_entry_id === null) manager.resetLeaf();
    else manager.branch(snapshot.leaf_entry_id);
  }

  const settingsManager = SettingsManager.create(cwd, agentDir);
  const skills = sandbox?.skills;
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noSkills: true,
    skillsOverride: (empty) => skills?.resources ?? empty,
    systemPromptOverride: () => systemPrompt,
    extensionFactories: [
      turnContext(memory?.items, sandbox?.history),
      ...(sandbox ? [sandboxInstructions(sandbox)] : []),
      ...(skills ? [skills.extension] : []),
      webSearchExtension(onTool, sandbox, !!config?.web_search),
    ],
  });
  await resourceLoader.reload();

  const options = {
    cwd,
    agentDir,
    settingsManager,
    resourceLoader,
    sessionManager: manager,
    ...sessionTools(sandbox, memory),
  };

  if (!config) return (await createAgentSession(options)).session;

  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  try {
    const model = resolveModel(modelRuntime, config);
    const { session } = await createAgentSession({ ...options, modelRuntime, model });
    return session;
  } catch (error) {
    await modelRuntime.dispose();
    throw error;
  }
}

export interface PiSessionOptions {
  memories?: PersonalMemory[];
  previous?: PiSessionSnapshot | undefined;
  provider?: ModelProvider;
  signal?: AbortSignal | undefined;
  sandbox?: SandboxOptions | undefined;
  attachments?: InputFile[];
  onTool?: (tool: ToolProgress) => void;
}

/** 每轮独立的 Pi 工作目录，成功、失败和中止时都释放会话并清理文件。 */
export async function withPiSession<T>(
  { previous, provider, sandbox, signal, attachments, onTool, memories }: PiSessionOptions,
  run: (session: AgentSession, turn?: TurnSandbox, memory?: TurnMemory) => Promise<T>,
): Promise<T> {
  const config = modelConfig(process.env, provider);
  const cwd = await mkdtemp(join(tmpdir(), 'yt-pi-prompt-'));
  const memory = memories && { items: memories };
  const turn = sandbox && new TurnSandbox(sandbox, attachments, onTool);
  const close = () => void turn?.close();
  signal?.addEventListener('abort', close, { once: true });
  try {
    signal?.throwIfAborted();
    const session = await createPiSession(cwd, join(cwd, 'agent'), previous, config, turn, onTool, memory);
    try {
      return await run(session, turn, memory);
    } finally {
      session.dispose();
      await session.modelRuntime.dispose();
    }
  } finally {
    signal?.removeEventListener('abort', close);
    await turn?.close();
    await rm(cwd, { recursive: true, force: true });
  }
}
