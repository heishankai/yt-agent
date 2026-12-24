const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AgentSession, AgentMessage } = require('@yt-agent/database');
const { AppDataSource } = require('../dist/database/data-source.js');
const { SessionsService } = require('../dist/modules/sessions/sessions.service.js');

test('创建会话后仅所属租户下的创建者能按 ID 读回会话和默认值', async (t) => {
  await AppDataSource.initialize();
  const runner = AppDataSource.createQueryRunner();

  // 即使断言失败，也会回滚本次测试写入的会话并关闭连接。
  t.after(async () => {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
      await AppDataSource.destroy();
    }
  });

  await runner.startTransaction();
  const sessions = runner.manager.getRepository(AgentSession);
  const messages = runner.manager.getRepository(AgentMessage);
  const service = new SessionsService(sessions, messages, { findRun: async () => undefined });

  const owner = { tenant_id: 'test-tenant', principal_id: 'test-user' };
  const created = await service.create(owner);
  assert.ok(created.id);

  const saved = await service.getById(created.id, owner);
  assert.equal(saved.id, created.id);
  assert.equal(saved.tenant_id, owner.tenant_id);
  assert.equal(saved.principal_id, owner.principal_id);
  assert.equal(saved.title, '新会话');
  assert.ok(saved.created_at instanceof Date);

  await assert.rejects(() => service.getById(created.id, { ...owner, principal_id: 'other-user' }), {
    status: 404,
    message: '会话不存在',
  });
  await assert.rejects(() => service.getById(created.id, { ...owner, tenant_id: 'other-tenant' }), {
    status: 404,
    message: '会话不存在',
  });

  await assert.rejects(
    () => service.saveUserMessage(created.id, { ...owner, principal_id: 'other-user' }, '越权提问'),
    {
      status: 404,
      message: '会话不存在',
    },
  );

  const message = await service.saveUserMessage(created.id, owner, '  你好  ');
  const history = await service.listMessages(created.id, owner);

  assert.equal(history.length, 1);
  assert.equal(history[0].id, message.id);
  assert.equal(history[0].session_id, created.id);
  assert.equal(history[0].role, 'user');
  assert.equal(history[0].content, '你好');
});

test('排队、延迟、执行和重试中的聊天不可删除，失败后可删除', async (t) => {
  const { randomUUID } = require('node:crypto');
  const { Queue, Worker, UnrecoverableError } = require('bullmq');
  const { JobsService } = require('../dist/modules/jobs/jobs.service.js');
  const connection = { host: process.env.REDIS_HOST ?? '127.0.0.1', port: Number(process.env.REDIS_PORT ?? 6379) };
  const name = 'delete-test-' + randomUUID();
  const queue = new Queue(name, { connection });
  const worker = new Worker(name, null, { connection, autorun: false });
  const jobs = new JobsService(queue);
  const db = await AppDataSource.initialize();
  const sessions = new SessionsService(db.getRepository(AgentSession), db.getRepository(AgentMessage), jobs);
  const owner = { tenant_id: randomUUID(), principal_id: randomUUID() };
  const { id } = await sessions.create(owner);
  t.after(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await db.manager.delete(AgentMessage, { session_id: id });
    await db.manager.delete(AgentSession, id);
    await db.destroy();
  });
  const user = await sessions.saveUserMessage(id, owner, '测试');
  const busy = () => assert.rejects(sessions.remove(id, owner), { status: 409 });
  const { job_id } = await sessions.enqueueRun(id, owner, (session_id) =>
    jobs.submitPrompt({ session_id, user_message_id: user.id, reply_message_id: randomUUID(), prompt: user.content }),
  );
  const currentRun = async () => (await sessions.listMessages(id, owner)).at(-1).run;
  assert.deepEqual(await currentRun(), { job_id, provider: 'qwen', stopping: false });
  await busy();
  const active = await worker.getNextJob('first', { block: false });
  assert.deepEqual(await currentRun(), { job_id, provider: 'qwen', stopping: false });
  await busy();
  await active.moveToDelayed(Date.now() + 60000, 'first');
  assert.deepEqual(await currentRun(), { job_id, provider: 'qwen', stopping: false });
  await busy();
  await active.promote();
  const retry = await worker.getNextJob('retry', { block: false });
  await retry.moveToFailed(new UnrecoverableError('测试失败'), 'retry', false);
  await sessions.enqueueRun(id, owner, (session_id) => jobs.retryRun(job_id, session_id));
  await busy();
  const last = await worker.getNextJob('last', { block: false });
  await last.moveToFailed(new UnrecoverableError('测试失败'), 'last', false);
  assert.equal(await currentRun(), undefined);
  assert.equal((await sessions.listMessages(id, owner)).length, 1);
  await sessions.remove(id, owner);
  await assert.rejects(
    sessions.enqueueRun(id, owner, () => jobs.retryRun(job_id, id)),
    { status: 404 },
  );
  assert.equal(await queue.getJobState(job_id), 'failed');
});
