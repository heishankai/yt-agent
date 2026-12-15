import type { DataSourceOptions } from 'typeorm';
import { AgentMessage } from './entities/agent/agent-message.entity';
import { AgentSession } from './entities/agent/agent-session.entity';

/**
 * 读取 PostgreSQL 环境变量，供 API 和 Worker 创建各自的数据库连接。
 * @returns PostgreSQL 连接参数和已注册的业务实体。
 */
export function postgresOptions() {
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) {
    throw new Error('缺少 PostgreSQL 连接密码，请设置 POSTGRES_PASSWORD');
  }

  return {
    type: 'postgres',
    host: process.env.POSTGRES_HOST ?? '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    username: process.env.POSTGRES_USER ?? 'yt_agent',
    password,
    database: process.env.POSTGRES_DB ?? 'yt_agent',
    entities: [AgentSession, AgentMessage],
    uuidExtension: 'pgcrypto',
    installExtensions: false,
    synchronize: false,
  } satisfies DataSourceOptions;
}
