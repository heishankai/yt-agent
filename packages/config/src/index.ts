import { isAbsolute } from 'node:path';
import type { ChatModel, ModelProvider } from '@yt-agent/types';
export type { ModelProvider };

type Env = NodeJS.ProcessEnv;

/** 读取必需值或采用默认值，保留密码等原值中的空格。 */
function setting(env: Env, name: string, fallback?: string): string {
  const value = env[name] ?? fallback;
  if (!value?.trim()) throw new Error(`请设置环境变量 ${name}`);
  return value;
}

/** 校验 TCP 端口；HTTP 监听允许使用 0 申请临时端口。 */
function port(env: Env, name: string, fallback: number, min = 1): number {
  const raw = setting(env, name, String(fallback)).trim();
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > 65535) {
    throw new Error(`${name} 必须是 ${min} 到 65535 之间的整数`);
  }
  return value;
}

/** 读取 API 的 HTTP 监听端口。 */
export function apiPort(env: Env = process.env) {
  return port(env, 'PORT', 3000, 0);
}

/** 读取队列生产者和消费者共用的 Redis 连接参数。 */
export function redisConfig(env: Env = process.env) {
  return { host: setting(env, 'REDIS_HOST', '127.0.0.1'), port: port(env, 'REDIS_PORT', 6379) };
}

/** 读取服务和迁移命令共用的数据库连接参数。 */
export function postgresConfig(env: Env = process.env) {
  return {
    host: setting(env, 'POSTGRES_HOST', '127.0.0.1'),
    port: port(env, 'POSTGRES_PORT', 5432),
    username: setting(env, 'POSTGRES_USER', 'yt_agent'),
    database: setting(env, 'POSTGRES_DB', 'yt_agent'),
    password: setting(env, 'POSTGRES_PASSWORD'),
  };
}

interface ProviderConfig {
  name: string;
  prefix: string;
  piProvider: string;
  defaultUrl?: string;
  defaultModel?: string;
}

// 模型列表按优先级返回，未指定模型时使用首个可用项。
const providers: Record<ModelProvider, ProviderConfig> = {
  openai: {
    name: 'OpenAI',
    prefix: 'OPENAI_',
    piProvider: 'openai',
    defaultUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.3-astra',
  },
  qwen: { name: '千问', prefix: '', piProvider: 'dashscope' },
};

function readModelConfig(env: Env, provider: ModelProvider) {
  const { prefix, piProvider, defaultUrl, defaultModel } = providers[provider];
  const baseUrl = setting(env, prefix + 'BASE_URL', defaultUrl).trim();
  const url = URL.parse(baseUrl);
  if (!url || !['https:', 'http:'].includes(url.protocol)) {
    throw new Error(`${prefix}BASE_URL 必须是有效的 HTTP 或 HTTPS 地址`);
  }
  setting(env, prefix + 'API_KEY');
  const modelId = setting(env, prefix + 'MODAL', defaultModel).trim();
  // 仅对百炼支持 Responses 的千问模型默认开启，其他兼容服务保留原有聊天接口。
  const bailian =
    (url.hostname.endsWith('.maas.aliyuncs.com') || /^dashscope(-intl|-us)?\.aliyuncs\.com$/.test(url.hostname)) &&
    /^qwen(?:(?:3\.[5-8]|4)-(?:plus|max|flash)(?:-|$)|-(?:plus|flash)$)/.test(modelId);
  const web_search =
    provider === 'openai'
      ? setting(env, 'OPENAI_WEB_SEARCH', 'true').trim() === 'true'
      : setting(env, 'QWEN_WEB_SEARCH', String(bailian)).trim() === 'true';
  return { baseUrl, modelId, piProvider, web_search };
}

/** 浏览器只接收选项和配置状态。 */
export function chatModels(env: Env = process.env): ChatModel[] {
  return (Object.keys(providers) as ModelProvider[]).map((provider) => {
    const name = providers[provider].name;
    try {
      const { modelId } = readModelConfig(env, provider);
      return { provider, name, model_id: modelId, available: true };
    } catch {
      return { provider, name, model_id: '', available: false };
    }
  });
}

/** 显式选择的模型配置有误时直接报错，避免把对话发送给其他服务。 */
export function modelConfig(env: Env = process.env, provider?: ModelProvider) {
  const selected = provider ?? chatModels(env).find((item) => item.available)?.provider;
  if (!selected) throw new Error('请配置 OpenAI 或千问模型');
  return readModelConfig(env, selected);
}

/**
 * 读取正整数并发限制，拒绝零、小数和含非数字字符的配置。
 * @param env 进程环境变量。
 * @param name 需要读取的配置名。
 * @param fallback 未配置时采用的默认值。
 * @returns 校验通过的并发数。
 * @throws 配置不合法时阻止 Worker 启动。
 */
function concurrencyLimit(env: Env, name: string, fallback: number): number {
  const raw = setting(env, name, String(fallback)).trim();
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} 必须是正整数`);
  }
  return value;
}

/**
 * 读取单个 Worker 的任务上限和跨 Worker 共享的每用户上限。
 * @param env 进程环境变量。
 * @returns Worker 启动时使用的并发配置。
 */
export function workerConfig(env: Env = process.env) {
  return {
    db_pool_size: concurrencyLimit(env, 'WORKER_DB_POOL_SIZE', 10),
    concurrency: concurrencyLimit(env, 'WORKER_CONCURRENCY', 100),
    max_active_chats_per_user: concurrencyLimit(env, 'MAX_ACTIVE_CHATS_PER_USER', 5),
  };
}

/** 只有 Worker 配置了 FC 专用密钥才开放沙箱工具，地域同时确定控制面和数据面。 */
export function sandboxConfig(env: Env = process.env) {
  const api_key = env.FC_SANDBOX_API_KEY?.trim();
  if (!api_key) return undefined;

  const region = setting(env, 'FC_SANDBOX_REGION', 'cn-hangzhou').trim();
  if (!/^[a-z]+(-[a-z0-9]+)+$/.test(region)) throw new Error('FC_SANDBOX_REGION 必须是阿里云地域 ID');
  if (env.E2B_SANDBOX_URL) throw new Error('FC 云沙箱不允许覆盖 E2B_SANDBOX_URL');

  const skills_dir = env.PI_SKILLS_DIR?.trim();
  if (skills_dir && !isAbsolute(skills_dir)) throw new Error('PI_SKILLS_DIR 必须是绝对路径');

  return {
    api_key,
    ...(skills_dir && { skills_dir }),
    domain: `${region}.e2b.fc.aliyuncs.com`,
    ...(env.FC_SANDBOX_OFFICE_BUNDLE && { office_bundle: env.FC_SANDBOX_OFFICE_BUNDLE }),
    template: setting(env, 'FC_SANDBOX_TEMPLATE', 'code-interpreter-v1').trim(),
  };
}

/**
 * 仅允许 Worker 读取配置中逐个列出的公开站点，未配置时只核对搜索返回的来源。
 * @param env 服务端环境变量。
 * @returns 允许正文核验的完整域名集合。
 */
export function verificationHosts(env: Env = process.env) {
  return new Set(
    (env.WEB_VERIFY_HOSTS ?? '')
      .toLowerCase()
      .split(',')
      .map((host) => host.trim())
      .filter(Boolean),
  );
}
