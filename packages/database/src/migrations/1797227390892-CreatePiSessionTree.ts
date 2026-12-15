import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePiSessionTree1797227390892 implements MigrationInterface {
  /**
   * 保存 Pi 原生会话头、按写入顺序排列的节点和每个分支的当前位置。
   * @param queryRunner 执行本次迁移的数据库连接。
   * @returns 表结构和会话内的节点引用创建完成后结束。
   */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE agent.sessions ADD COLUMN pi_header jsonb');

    await queryRunner.query(`
      CREATE TABLE agent.session_entries (
        session_id uuid NOT NULL REFERENCES agent.sessions (id),
        entry_seq bigint GENERATED ALWAYS AS IDENTITY,
        payload jsonb NOT NULL,
        entry_id text GENERATED ALWAYS AS (payload ->> 'id') STORED,
        parent_id text GENERATED ALWAYS AS (payload ->> 'parentId') STORED,
        PRIMARY KEY (session_id, entry_id),
        UNIQUE (session_id, entry_seq),
        FOREIGN KEY (session_id, parent_id)
          REFERENCES agent.session_entries (session_id, entry_id)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE agent.session_branches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES agent.sessions (id),
        name text NOT NULL,
        leaf_entry_id text,
        FOREIGN KEY (session_id, leaf_entry_id)
          REFERENCES agent.session_entries (session_id, entry_id)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX session_branches_session_idx ON agent.session_branches (session_id)
    `);
  }

  /**
   * 按照分支、节点、会话头的顺序删除本次迁移新增的数据结构。
   * @param queryRunner 执行本次回滚的数据库连接。
   * @returns 分支表、节点表和会话头字段删除后结束。
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE agent.session_branches');
    await queryRunner.query('DROP TABLE agent.session_entries');
    await queryRunner.query('ALTER TABLE agent.sessions DROP COLUMN pi_header');
  }
}
