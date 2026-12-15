const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { AppDataSource } = require('../dist/database/data-source.js');
const migrations = require('@yt-agent/database');

test('升级后旧分支独立续聊，继承 Pi 节点，保留专属消息及待处理任务的 ID', async (t) => {
  await AppDataSource.initialize();
  const runner = AppDataSource.createQueryRunner();
  t.after(async () => {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
      await AppDataSource.destroy();
    }
  });
  await runner.startTransaction();
  const schema = 'migration_test_' + randomUUID().replaceAll('-', '');
  const db = { query: (sql, args) => runner.query(sql.replace(/\bagent\b/g, schema), args) };
  for (const migration of [
    migrations.CreateAgentSessions1797141993326,
    migrations.CreateAgentMessages1797176090085,
    migrations.CreatePiSessionTree1797227390892,
    migrations.LinkMessagesToPiEntries1797228106396,
    migrations.TrackMessageBranch1797230165186,
  ])
    await new migration().up(db);

  const root = randomUUID(),
    child = randomUUID(),
    pending = randomUUID(),
    reply = randomUUID();
  await db.query("INSERT INTO agent.sessions (id, tenant_id, principal_id, pi_header) VALUES ($1,'t','u',$2)", [
    root,
    { type: 'session', id: root },
  ]);
  const entries = [
    { type: 'message', id: 'a', parentId: null, message: { role: 'user', content: '共同问题' } },
    { type: 'compaction', id: 'b', parentId: 'a', summary: '周五到货', firstKeptEntryId: 'a' },
    { type: 'message', id: 'c', parentId: 'b', message: { role: 'assistant', content: '原聊天回复' } },
    { type: 'message', id: 'd', parentId: 'b', message: { role: 'assistant', content: '独立聊天回复' } },
  ];
  for (const entry of entries) {
    await db.query('INSERT INTO agent.session_entries (session_id, payload) VALUES ($1,$2)', [
      root,
      { ...entry, timestamp: '2026-01-01T00:00:00Z' },
    ]);
  }
  await db.query(
    `INSERT INTO agent.session_branches (id, session_id, name, leaf_entry_id) VALUES
    ($1,$1,'主分支','c'), ($2,$1,'另一方案','d')`,
    [root, child],
  );
  await db.query(
    `INSERT INTO agent.messages (id,session_id,role,content,pi_entry_id,submitted_branch_id) VALUES
    ($3,$1,'assistant','独立聊天回复','d',NULL), ($4,$1,'user','未完成提问',NULL,$2)`,
    [root, child, reply, pending],
  );
  await new migrations.LinearChatSessions1797296400000().up(db);
  const [converted] = await db.query('SELECT * FROM agent.sessions WHERE id=$1', [child]);
  assert.equal(converted.leaf_entry_id, 'd');
  assert.equal(converted.title, '另一方案');
  assert.deepEqual([converted.tenant_id, converted.principal_id, converted.pi_header.id], ['t', 'u', child]);
  assert.deepEqual(await db.query('SELECT leaf_entry_id FROM agent.sessions WHERE id=$1', [root]), [
    { leaf_entry_id: 'c' },
  ]);
  const nodes = await db.query('SELECT payload FROM agent.session_entries WHERE session_id=$1 ORDER BY entry_seq', [
    child,
  ]);
  assert.deepEqual(
    nodes.map((n) => n.payload.id),
    ['a', 'b', 'd'],
  );
  assert.equal(nodes[1].payload.summary, '周五到货');
  const rows = await db.query('SELECT id, content FROM agent.messages WHERE session_id=$1', [child]);
  assert.equal(rows.length, 3);
  assert.ok(rows.some((m) => m.content === '共同问题'));
  assert.ok(rows.some((m) => m.id === reply));
  assert.ok(rows.some((m) => m.id === pending));
  assert.deepEqual(await db.query('SELECT id FROM agent.messages WHERE session_id=$1', [root]), []);
});
