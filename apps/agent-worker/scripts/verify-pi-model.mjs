import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPiSession } from '@yt-agent/pi-adapter';

const { BASE_URL, API_KEY, MODAL: modelId } = process.env;
if (!BASE_URL || !API_KEY || !modelId) {
  throw new Error('缺少 BASE_URL、API_KEY 或 MODAL');
}

const cwd = await mkdtemp(join(tmpdir(), 'yt-pi-model-'));
const agentDir = join(cwd, 'agent');

try {
  await mkdir(agentDir);

  // Pi 从环境变量读取密钥，临时文件里只保存变量名。
  const providers = {
    dashscope: {
      baseUrl: BASE_URL,
      api: 'openai-completions',
      apiKey: '$API_KEY',
      models: [{ id: modelId }],
    },
  };
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers }));
  await writeFile(
    join(agentDir, 'settings.json'),
    JSON.stringify({ defaultProvider: 'dashscope', defaultModel: modelId }),
  );

  const session = await createPiSession(cwd, agentDir);
  try {
    if (session.model?.provider !== 'dashscope' || session.model.id !== modelId) {
      throw new Error('Pi 没有选中配置的模型，请检查 models.json 和 MODAL');
    }

    await session.prompt('请只回复四个字：模型已连接');
    const reply = session.messages.at(-1);
    if (reply?.role !== 'assistant' || reply.stopReason === 'error' || reply.stopReason === 'aborted') {
      throw new Error(reply?.errorMessage || '模型调用未正常完成');
    }

    const text = session.getLastAssistantText()?.trim();
    if (!text) throw new Error('模型返回了空文本');
    console.log(text);
  } finally {
    session.dispose();
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
