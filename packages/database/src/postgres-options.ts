import { postgresConfig } from '@yt-agent/config';
import type { DataSourceOptions } from 'typeorm';
import { AgentMessage } from './entities/agent/agent-message.entity';
import { AgentSession } from './entities/agent/agent-session.entity';

/**
 * 读取 PostgreSQL 环境变量，供 API 和 Worker 创建各自的数据库连接。
 * @returns PostgreSQL 连接参数和已注册的业务实体。
 */
export function postgresOptions() {
  return {
    type: 'postgres',
    ...postgresConfig(),
    entities: [AgentSession, AgentMessage],
    uuidExtension: 'pgcrypto',
    installExtensions: false,
    synchronize: false,
  } satisfies DataSourceOptions;
}
