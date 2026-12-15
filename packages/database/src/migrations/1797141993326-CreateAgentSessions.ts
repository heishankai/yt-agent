import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAgentSessions1797141993326 implements MigrationInterface {
  /**
   * 创建会话表和按归属查询会话列表的索引。
   * @param queryRunner 执行本次迁移的数据库连接。
   * @returns 建表和创建索引完成后结束。
   */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS agent');
    await queryRunner.query(`
      CREATE TABLE agent.sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id text NOT NULL,
        principal_id text NOT NULL,
        title text NOT NULL DEFAULT '新会话',
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX sessions_owner_created_idx
      ON agent.sessions (tenant_id, principal_id, created_at DESC)
    `);
  }

  /**
   * 删除会话表及其中的数据。
   * @param queryRunner 执行本次回滚的数据库连接。
   * @returns 删除会话表后结束。
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE agent.sessions');
  }
}
