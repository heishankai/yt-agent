import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPiSession, type PiSessionSnapshot } from './index.js';

/**
 * 在独立会话中向模型发送一次 prompt，返回回复文本。
 * @param prompt 用户本次提交的问题。
 * @returns 模型最终回复文本。
 */
export async function runPrompt(prompt: string): Promise<string> {
  const { text } = await runPromptWithSession(prompt);
  return text;
}

/**
 * 在当前会话中运行一次提问，并取回 Pi 的完整会话记录。
 * @param prompt 本轮问题。
 * @param previous 上次持久化的会话数据；首次对话可省略。
 * @returns 模型回复、本轮提问和最终回复的节点 ID，以及更新后的会话快照。
 */
export async function runPromptWithSession(
  prompt: string,
  previous?: PiSessionSnapshot,
): Promise<{ text: string; user_entry_id: string; assistant_entry_id: string; snapshot: PiSessionSnapshot }> {
  if (!prompt.trim()) {
    throw new Error('prompt 不能为空');
  }

  // 沿用当前 .env 里的变量名 MODAL。
  const { BASE_URL: baseUrl, API_KEY, MODAL: modelId } = process.env;
  if (!baseUrl || !API_KEY || !modelId) {
    throw new Error('缺少 BASE_URL、API_KEY 或 MODAL');
  }

  const cwd = await mkdtemp(join(tmpdir(), 'yt-pi-prompt-'));
  const agentDir = join(cwd, 'agent');

  try {
    await mkdir(agentDir);

    const models = {
      providers: {
        dashscope: {
          baseUrl,
          api: 'openai-completions',
          apiKey: '$API_KEY',
          models: [{ id: modelId }],
        },
      },
    };

    const settings = {
      defaultProvider: 'dashscope',
      defaultModel: modelId,
    };

    await writeFile(join(agentDir, 'models.json'), JSON.stringify(models));
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify(settings));

    const session = await createPiSession(cwd, agentDir, previous);
    try {
      if (session.model?.provider !== 'dashscope' || session.model.id !== modelId) {
        throw new Error(`Pi 未选中配置的模型：${modelId}`);
      }

      // 会话准备好后，从这里开始向模型发送请求。
      const manager = session.sessionManager;
      const start = manager.getEntries().length;
      await session.prompt(prompt);

      const reply = session.messages.at(-1);
      if (reply?.role !== 'assistant') {
        throw new Error('模型未返回助手消息');
      }
      if (reply.stopReason === 'error' || reply.stopReason === 'aborted') {
        throw new Error(reply.errorMessage || '模型调用未正常完成');
      }

      const text = session.getLastAssistantText()?.trim();
      if (!text) {
        throw new Error('模型返回了空文本');
      }

      const entries = manager.getEntries();
      const newIds = new Set(entries.slice(start).map((entry) => entry.id));
      const turn = manager.getBranch().filter((entry) => newIds.has(entry.id));
      const user = turn.find((entry) => entry.type === 'message' && entry.message.role === 'user');
      const assistant = turn.findLast((entry) => entry.type === 'message' && entry.message.role === 'assistant');
      if (!user || !assistant) throw new Error('Pi 本轮缺少提问或回复节点');
      const header = manager.getHeader();
      if (!header) throw new Error('Pi 会话缺少会话头');
      return {
        text,
        user_entry_id: user.id,
        assistant_entry_id: assistant.id,
        snapshot: { header, entries, leaf_entry_id: manager.getLeafId() },
      };
    } finally {
      session.dispose();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
