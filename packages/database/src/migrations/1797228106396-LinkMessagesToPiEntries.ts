import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkMessagesToPiEntries1797228106396 implements MigrationInterface {
  /**
   * 允许消息引用同一会话中的 Pi 节点。尚无节点的消息保留为空。
   * @param queryRunner 执行迁移的数据库连接。
   * @returns 消息列和引用约束创建完成后结束。
   */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE agent.messages
        ADD COLUMN pi_entry_id text,
        ADD CONSTRAINT messages_pi_entry_fk FOREIGN KEY (session_id, pi_entry_id)
          REFERENCES agent.session_entries (session_id, entry_id),
        ADD CONSTRAINT messages_pi_entry_unique UNIQUE (session_id, pi_entry_id)
    `);
  }

  /**
   * 移除消息与 Pi 节点的关联字段。
   * @param queryRunner 执行回滚的数据库连接。
   * @returns 关联字段及其约束移除后结束。
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE agent.messages DROP COLUMN pi_entry_id');
  }
}
