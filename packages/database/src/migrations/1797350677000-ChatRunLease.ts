import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ChatRunLease1797350677000 implements MigrationInterface {
  /**
   * 在会话上记录临时执行权，只为已分配执行权的行维护用户索引。
   * @param db 本次迁移使用的数据库连接。
   */
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      ALTER TABLE agent.sessions
        ADD COLUMN run_lease_id uuid,
        ADD COLUMN run_expires_at timestamptz,
        ADD CONSTRAINT sessions_run_lease_pair CHECK ((run_lease_id IS NULL) = (run_expires_at IS NULL))
    `);
    await db.query(`
      CREATE INDEX sessions_active_owner_idx ON agent.sessions (tenant_id, principal_id)
      WHERE run_lease_id IS NOT NULL
    `);
  }

  /**
   * 回滚前先停止使用租约的 Worker，聊天历史保持不变。
   * @param db 本次迁移使用的数据库连接。
   */
  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE agent.sessions DROP COLUMN run_lease_id, DROP COLUMN run_expires_at');
  }
}
