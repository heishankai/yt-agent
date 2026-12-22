const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { DataSource } = require('typeorm');
const { AgentSession, postgresOptions } = require('@yt-agent/database');
const { ChatLease, ChatCapacityBusy } = require('../dist/chat-lease.js');

test('租约续期、用户限额、过期接管和旧任务隔离', async (t) => {
  const db = await new DataSource(postgresOptions()).initialize();
  const runner = db.createQueryRunner();
  t.after(async () => {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
      await db.destroy();
    }
  });
  await runner.startTransaction();
  const tx = runner.manager;
  const tenant = randomUUID();
  const sessions = tx.getRepository(AgentSession);
  const a = await sessions.save({ tenant_id: tenant, principal_id: 'U1' });
  const b = await sessions.save({ tenant_id: tenant, principal_id: 'U1' });
  const acquire = (lease) => lease.acquire(tx, tenant, 'U1', 1);
  const current = async () =>
    (await tx.query('SELECT run_lease_id,run_expires_at FROM agent.sessions WHERE id=$1', [a.id]))[0];
  const old = new ChatLease(tx, a.id);
  const other = new ChatLease(tx, b.id);
  await acquire(old);
  await assert.rejects(acquire(other), ChatCapacityBusy);
  const original = await current();
  await tx.query("UPDATE agent.sessions SET run_expires_at=clock_timestamp()+interval '10 seconds' WHERE id=$1", [
    a.id,
  ]);
  await old.renew();
  assert.ok((await current()).run_expires_at >= original.run_expires_at);

  // 模拟进程崩溃，过期后不再占用名额。旧执行不能续期、写入或清除新租约。
  await tx.query("UPDATE agent.sessions SET run_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [a.id]);
  await assert.rejects(old.renew(), ChatCapacityBusy);
  await assert.rejects(old.finish(tx, null), ChatCapacityBusy);
  await acquire(other);
  await other.release();
  const next = new ChatLease(tx, a.id);
  await acquire(next);
  const replacement = await current();
  assert.notEqual(replacement.run_lease_id, original.run_lease_id);
  await assert.rejects(old.renew(), ChatCapacityBusy);
  await assert.rejects(old.finish(tx, null), ChatCapacityBusy);
  await old.release();
  assert.deepEqual(await current(), replacement);

  // 即使租约有效也必须从同一个历史位置提交。
  await assert.rejects(next.finish(tx, 'different-leaf'), ChatCapacityBusy);
  await next.finish(tx, null);
  assert.deepEqual(await current(), { run_lease_id: null, run_expires_at: null });
});
