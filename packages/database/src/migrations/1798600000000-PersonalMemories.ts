import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PersonalMemories1798600000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    // 已确认的个人偏好独立于聊天生命周期。来源只保留消息标识。
    await runner.query(`CREATE TABLE agent.memories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id text NOT NULL,
      principal_id text NOT NULL,
      content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 120),
      source_message_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT memories_owner_content_key UNIQUE (tenant_id, principal_id, content)
    )`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE agent.memories');
  }
}
