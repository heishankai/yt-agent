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
  const service = new SessionsService(sessions, messages);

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
