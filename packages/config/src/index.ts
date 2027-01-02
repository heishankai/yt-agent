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

/** 默认只接受正整数，端口可指定上下界。 */
function integer(env: Env, name: string, fallback: number, range?: [number, number]) {
  const raw = setting(env, name, String(fallback)).trim();
  const value = Number(raw);
  const [min, max] = range ?? [1, Number.MAX_SAFE_INTEGER];
  if (!/^\d+$/.test(raw) || value < min || value > max) {
    throw new Error(range ? `${name} 必须是 ${min} 到 ${max} 之间的整数` : `${name} 必须是正整数`);
  }
  return value;
}

function port(env: Env, name: string, fallback: number, min = 1) {
  return integer(env, name, fallback, [min, 65535]);
}

/** HTTP 允许使用 0 申请临时端口。 */
export function apiPort(env: Env = process.env) {
  return port(env, 'PORT', 3000, 0);
}

/** 读取队列生产者和消费者共用的 Redis 连接参数。 */
export function redisConfig(env: Env = process.env) {
  return {
    host: setting(env, 'REDIS_HOST', '127.0.0.1'),
    port: port(env, 'REDIS_PORT', 6379),
  };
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

/** 每个 Worker 的容量和跨 Worker 共享的用户限额。 */
export function workerConfig(env: Env = process.env) {
  return {
    db_pool_size: integer(env, 'WORKER_DB_POOL_SIZE', 10),
    concurrency: integer(env, 'WORKER_CONCURRENCY', 100),
    max_active_chats_per_user: integer(env, 'MAX_ACTIVE_CHATS_PER_USER', 5),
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

const providerOrder = Object.keys(providers) as ModelProvider[];

// 兼容代理须显式开启搜索，百炼仅对支持 Responses 的千问模型默认开启。
function supportsQwenSearch(host: string, modelId: string) {
  const bailian = host.endsWith('.maas.aliyuncs.com') || /^dashscope(-intl|-us)?\.aliyuncs\.com$/.test(host);
  if (!bailian) return false;
  return /^qwen-(plus|flash)$/.test(modelId) || /^qwen(3\.[5-8]|4)-(plus|max|flash)(-|$)/.test(modelId);
}

function readModelConfig(env: Env, provider: ModelProvider) {
  const { prefix, piProvider, defaultUrl, defaultModel } = providers[provider];
  const baseUrl = setting(env, prefix + 'BASE_URL', defaultUrl).trim();
  const url = URL.parse(baseUrl);
  if (!url || !['https:', 'http:'].includes(url.protocol)) {
    throw new Error(`${prefix}BASE_URL 必须是有效的 HTTP 或 HTTPS 地址`);
  }
  setting(env, prefix + 'API_KEY');
  const modelId = setting(env, prefix + 'MODAL', defaultModel).trim();
  const defaultSearch = provider === 'openai' || supportsQwenSearch(url.hostname, modelId);
  const searchKey = `${provider.toUpperCase()}_WEB_SEARCH`;
  const web_search = setting(env, searchKey, String(defaultSearch)).trim() === 'true';
  return { baseUrl, modelId, piProvider, web_search };
}

function tryReadModelConfig(env: Env, provider: ModelProvider) {
  try {
    return readModelConfig(env, provider);
  } catch {
    return undefined;
  }
}

/** 浏览器只接收选项和配置状态。 */
export function chatModels(env: Env = process.env): ChatModel[] {
  return providerOrder.map((provider) => {
    const config = tryReadModelConfig(env, provider);
    return { provider, name: providers[provider].name, model_id: config?.modelId ?? '', available: !!config };
  });
}

/** 显式选择时直接校验，避免把对话发送给其他服务。 */
export function modelConfig(env: Env = process.env, provider?: ModelProvider) {
  if (provider != null) return readModelConfig(env, provider);
  for (const candidate of providerOrder) {
    const config = tryReadModelConfig(env, candidate);
    if (config) return config;
  }
  throw new Error('请配置 OpenAI 或千问模型');
}
