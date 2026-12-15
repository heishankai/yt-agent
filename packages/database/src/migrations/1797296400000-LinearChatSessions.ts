import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinearChatSessions1797296400000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(
      'LOCK TABLE agent.sessions, agent.messages, agent.session_entries, agent.session_branches IN ACCESS EXCLUSIVE MODE',
    );
    await db.query('ALTER TABLE agent.sessions ADD COLUMN leaf_entry_id text');
    await db.query(`
      UPDATE agent.sessions s SET leaf_entry_id = b.leaf_entry_id
      FROM agent.session_branches b WHERE b.id = s.id AND b.session_id = s.id
    `);

    // 保存每条历史路径，子聊天只继承分叉点之前的共同上下文。
    await db.query(`
      CREATE TEMP TABLE old_chat_paths ON COMMIT DROP AS
      WITH RECURSIVE paths(source_id, chat_id, entry_id) AS (
        SELECT b.session_id, b.id, b.leaf_entry_id FROM agent.session_branches b
        WHERE b.leaf_entry_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM agent.session_branches c WHERE c.session_id = b.session_id AND c.id <> c.session_id
        )
        UNION ALL
        SELECT p.source_id, p.chat_id, e.parent_id FROM paths p
        JOIN agent.session_entries e ON e.session_id = p.source_id AND e.entry_id = p.entry_id
        WHERE e.parent_id IS NOT NULL
      ) SELECT * FROM paths
    `);
    await db.query('CREATE UNIQUE INDEX ON old_chat_paths (source_id, chat_id, entry_id)');
    await db.query(`
      INSERT INTO agent.sessions (id, tenant_id, principal_id, title, created_at, pi_header, leaf_entry_id)
      SELECT b.id, s.tenant_id, s.principal_id,
        CASE WHEN b.name = '新分支' THEN '历史聊天 · ' || left(b.id::text, 8) ELSE b.name END,
        s.created_at, jsonb_set(s.pi_header, '{id}', to_jsonb(b.id::text)), b.leaf_entry_id
      FROM agent.session_branches b JOIN agent.sessions s ON s.id = b.session_id
      WHERE b.id <> b.session_id
    `);
    await db.query(`
      INSERT INTO agent.session_entries (session_id, payload)
      SELECT p.chat_id, e.payload FROM old_chat_paths p
      JOIN agent.session_entries e ON e.session_id = p.source_id AND e.entry_id = p.entry_id
      WHERE p.chat_id <> p.source_id ORDER BY e.entry_seq
    `);

    // 旧界面会直接显示尚未关联业务消息的 Pi 文本；转换时把这些文本一并保留。
    await db.query(`
      CREATE TEMP TABLE inherited_messages ON COMMIT DROP AS
      SELECT p.*, m.id AS message_id, COALESCE(m.submitted_branch_id, parent.submitted_branch_id) AS origin_id,
        e.payload->'message'->>'role' AS role,
        COALESCE(m.content, CASE jsonb_typeof(e.payload->'message'->'content')
          WHEN 'string' THEN e.payload->'message'->>'content'
          WHEN 'array' THEN (SELECT string_agg(part->>'text', '' ORDER BY ord)
            FROM jsonb_array_elements(e.payload->'message'->'content') WITH ORDINALITY AS parts(part, ord)
            WHERE part->>'type' = 'text') END) AS content,
        COALESCE((e.payload->>'timestamp')::timestamptz, m.created_at) AS created_at
      FROM old_chat_paths p
      JOIN agent.session_entries e ON e.session_id = p.source_id AND e.entry_id = p.entry_id
      LEFT JOIN agent.messages m ON m.session_id = p.source_id AND m.pi_entry_id = p.entry_id
      LEFT JOIN agent.messages parent ON parent.session_id = p.source_id AND parent.pi_entry_id = e.parent_id
      WHERE p.chat_id <> p.source_id AND e.payload->>'type' = 'message'
        AND e.payload->'message'->>'role' IN ('user', 'assistant')
    `);
    // 专属消息沿用原 UUID，队列中已存在的任务仍可找到自己的提问和回复。
    await db.query(`
      WITH moved AS (
        SELECT DISTINCT ON (i.message_id) i.message_id, i.chat_id, i.created_at
        FROM inherited_messages i WHERE i.message_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM old_chat_paths main WHERE main.source_id = i.source_id
            AND main.chat_id = main.source_id AND main.entry_id = i.entry_id
        ) ORDER BY i.message_id, (i.chat_id = i.origin_id) DESC NULLS LAST, i.chat_id
      )
      UPDATE agent.messages m SET session_id = moved.chat_id, created_at = moved.created_at
      FROM moved WHERE m.id = moved.message_id
    `);
    await db.query(`
      INSERT INTO agent.messages (session_id, pi_entry_id, role, content, created_at)
      SELECT i.chat_id, i.entry_id, i.role, i.content, i.created_at FROM inherited_messages i
      WHERE i.content IS NOT NULL
      ON CONFLICT (session_id, pi_entry_id) DO NOTHING
    `);
    await db.query(`
      UPDATE agent.messages m SET session_id = b.id FROM agent.session_branches b
      WHERE m.session_id = b.session_id AND m.submitted_branch_id = b.id
        AND m.pi_entry_id IS NULL AND b.id <> b.session_id
    `);
    await db.query('ALTER TABLE agent.messages DROP COLUMN submitted_branch_id');
    await db.query('DROP TABLE agent.session_branches');
    await db.query(`ALTER TABLE agent.sessions ADD CONSTRAINT sessions_leaf_entry_fk
      FOREIGN KEY (id, leaf_entry_id) REFERENCES agent.session_entries (session_id, entry_id)
      DEFERRABLE INITIALLY DEFERRED`);
  }

  async down(db: QueryRunner): Promise<void> {
    // 恢复旧版可读的结构，已独立的聊天各自保留历史及当前位置。
    await db.query(`CREATE TABLE agent.session_branches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id uuid NOT NULL REFERENCES agent.sessions (id), name text NOT NULL,
      leaf_entry_id text, FOREIGN KEY (session_id, leaf_entry_id)
        REFERENCES agent.session_entries (session_id, entry_id))`);
    await db.query('CREATE INDEX session_branches_session_idx ON agent.session_branches (session_id)');
    await db.query(`INSERT INTO agent.session_branches (id, session_id, name, leaf_entry_id)
      SELECT id, id, '主分支', leaf_entry_id FROM agent.sessions WHERE pi_header IS NOT NULL`);
    await db.query('ALTER TABLE agent.messages ADD COLUMN submitted_branch_id uuid');
    await db.query('ALTER TABLE agent.sessions DROP COLUMN leaf_entry_id');
  }
}
