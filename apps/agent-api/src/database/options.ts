import { postgresOptions } from '@yt-agent/database';

/**
 * 读取环境变量，生成 API 使用的 PostgreSQL 连接配置。
 * @returns PostgreSQL 连接及实体加载配置。
 */
export function databaseOptions() {
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) {
    throw new Error('缺少 PostgreSQL 连接密码，请设置 POSTGRES_PASSWORD');
  }

  return { ...postgresOptions(), autoLoadEntities: true };
}
