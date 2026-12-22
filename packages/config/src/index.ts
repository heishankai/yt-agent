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

/** 验证模型服务地址和凭据。Pi 按环境变量名直接读取密钥。 */
export function modelConfig(env: Env = process.env) {
  const baseUrl = setting(env, 'BASE_URL').trim();
  if (!URL.canParse(baseUrl) || !['https:', 'http:'].includes(new URL(baseUrl).protocol)) {
    throw new Error('BASE_URL 必须是有效的 HTTP 或 HTTPS 地址');
  }
  setting(env, 'API_KEY');
  return { baseUrl, modelId: setting(env, 'MODAL').trim() };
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
