import { postgresOptions } from '@yt-agent/database';

/**
 * 读取环境变量，生成 API 使用的 PostgreSQL 连接配置。
 * @returns PostgreSQL 连接及实体加载配置。
 */
export function databaseOptions() {
  return { ...postgresOptions(), autoLoadEntities: true };
}
