import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAgentMessages1797176090085 implements MigrationInterface {
  /**
   * 创建会话消息表，并为按会话读取历史消息建立索引。
   * @param queryRunner 执行本次迁移的数据库连接。
   * @returns 消息表和索引创建完成后结束。
   */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE agent.messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES agent.sessions (id),
        role text NOT NULL CHECK (role IN ('user', 'assistant')),
        content text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX messages_session_created_idx
      ON agent.messages (session_id, created_at, id)
    `);
  }

  /**
   * 回滚本次迁移，删除消息表及其中的记录。
   * @param queryRunner 执行本次回滚的数据库连接。
   * @returns 消息表删除后结束。
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE agent.messages');
  }
}
