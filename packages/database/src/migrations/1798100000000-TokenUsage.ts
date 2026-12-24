import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TokenUsage1798100000000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE agent.token_usage (
        reply_message_id uuid UNIQUE REFERENCES agent.messages(id) ON DELETE CASCADE,
        session_id uuid NOT NULL REFERENCES agent.sessions(id) ON DELETE CASCADE,
        pi_entry_id text NOT NULL,
        tenant_id text NOT NULL,
        principal_id text NOT NULL,
        provider text NOT NULL,
        model_id text NOT NULL,
        input_tokens integer NOT NULL CHECK (input_tokens >= 0),
        output_tokens integer NOT NULL CHECK (output_tokens >= 0),
        cache_read_tokens integer NOT NULL CHECK (cache_read_tokens >= 0),
        cache_write_tokens integer NOT NULL CHECK (cache_write_tokens >= 0),
        total_tokens integer GENERATED ALWAYS AS
          (input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) STORED,
        context_tokens integer,
        context_window integer,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (session_id, pi_entry_id),
        FOREIGN KEY (session_id, pi_entry_id)
          REFERENCES agent.session_entries(session_id, entry_id) ON DELETE CASCADE
      )
    `);
    await db.query('CREATE INDEX token_usage_session_idx ON agent.token_usage (session_id, created_at)');
    await db.query('CREATE INDEX token_usage_owner_idx ON agent.token_usage (tenant_id, principal_id, created_at)');

    // 早期消息没有 pi_entry_id，保留节点用量并将 reply_message_id 留空。
    await db.query(`
      INSERT INTO agent.token_usage (
        reply_message_id, session_id, pi_entry_id, tenant_id, principal_id, provider, model_id,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, created_at
      )
      SELECT m.id, e.session_id, e.entry_id, s.tenant_id, s.principal_id,
        CASE msg->>'provider' WHEN 'dashscope' THEN 'qwen' ELSE msg->>'provider' END,
        msg->>'model', COALESCE((msg#>>'{usage,input}')::int, 0),
        COALESCE((msg#>>'{usage,output}')::int, 0), COALESCE((msg#>>'{usage,cacheRead}')::int, 0),
        COALESCE((msg#>>'{usage,cacheWrite}')::int, 0),
        COALESCE(m.created_at, (e.payload->>'timestamp')::timestamptz, s.created_at)
      FROM agent.session_entries e
      JOIN agent.sessions s ON s.id = e.session_id
      LEFT JOIN agent.messages m ON e.session_id = m.session_id AND e.entry_id = m.pi_entry_id AND m.role = 'assistant'
      CROSS JOIN LATERAL (SELECT e.payload->'message' AS msg) p
      WHERE msg->>'role' = 'assistant' AND msg->>'stopReason' IS DISTINCT FROM 'error'
        AND msg->>'provider' IS NOT NULL AND msg->>'model' IS NOT NULL
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE agent.token_usage');
  }
}
