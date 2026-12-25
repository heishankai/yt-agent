const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { NestFactory } = require('@nestjs/core');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { API_PREFIX } = require('@yt-agent/constants');
const { AppModule } = require('../dist/app.module.js');

let app;

before(async () => {
  app = await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix(API_PREFIX);
  await app.init();
});

after(async () => {
  await app?.close();
});

test('GET /yt-agent/api/health 返回统一成功响应', async () => {
  const response = await app.inject({ method: 'GET', url: '/yt-agent/api/health' });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    code: 0,
    data: { status: 'ok' },
    message: '操作成功',
    success: true,
  });
});

test('不存在的路由保留 HTTP 404，并返回统一失败响应', async () => {
  const response = await app.inject({ method: 'GET', url: '/yt-agent/api/missing' });

  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), {
    code: 404,
    data: null,
    message: 'Cannot GET /yt-agent/api/missing',
    success: false,
  });
});

test('查询不存在的任务时返回业务 404', async () => {
  const response = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/jobs/no-such-job`,
  });

  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), {
    code: 404,
    data: null,
    message: '任务不存在',
    success: false,
  });
});

test('新建聊天后沿当前会话提问，独立读取历史并校验归属', async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    BASE_URL: 'http://localhost/v1',
    API_KEY: 'test',
    MODAL: 'local',
    OPENAI_API_KEY: '',
    OPENAI_BASE_URL: 'http://localhost/v1',
  };
  delete process.env.OPENAI_MODAL;
  t.after(() => {
    process.env = previous;
  });
  const { randomUUID } = require('node:crypto');
  const { DataSource } = require('typeorm');
  const { AgentSession, AgentMessage } = require('@yt-agent/database');
  const { JobsService } = require('../dist/modules/jobs/jobs.service.js');
  const db = app.get(DataSource);
  const base = API_PREFIX + '/sessions';
  const create = await app.inject({ method: 'POST', url: base });
  assert.equal(create.statusCode, 201);
  const session_id = create.json().data.id;
  const other_id = randomUUID();
  await db.manager.insert(AgentSession, { id: other_id, tenant_id: randomUUID(), principal_id: randomUUID() });
  t.after(() =>
    db.transaction(async (tx) => {
      await tx.delete(AgentMessage, { session_id });
      await tx.delete(AgentSession, [session_id, other_id]);
      await tx.query('DELETE FROM agent.oss_deletions WHERE object_key=$1', ['test/' + session_id]);
    }),
  );
  const submit = t.mock.method(app.get(JobsService), 'submitPrompt', async () => ({ job_id: 'test-job' }));
  const stale = await app.inject({
    method: 'POST',
    url: base + '/' + session_id + '/runs',
    payload: { prompt: '旧页面', branch_id: other_id },
  });
  assert.equal(stale.statusCode, 400);
  for (const provider of ['unknown', 'openai', null]) {
    const denied = await app.inject({
      method: 'POST',
      url: base + '/' + session_id + '/runs',
      payload: { prompt: '无效请求', provider },
    });
    assert.equal(denied.statusCode, 400);
  }
  assert.equal(submit.mock.callCount(), 0);
  process.env.OPENAI_API_KEY = 'openai-test';
  const models = await app.inject({ method: 'GET', url: base + '/models' });
  assert.deepEqual(models.json().data, [
    { provider: 'openai', name: 'OpenAI', model_id: 'gpt-6.3-astra', available: true },
    { provider: 'qwen', name: '千问', model_id: 'local', available: true },
  ]);
  for (const payload of [{ prompt: '周五那天到货' }, { prompt: '到哪了？', provider: 'qwen' }]) {
    const run = await app.inject({ method: 'POST', url: base + '/' + session_id + '/runs', payload });
    assert.equal(run.statusCode, 202, run.body);
  }
  const history = await app.inject({ method: 'GET', url: base + '/' + session_id + '/messages' });
  assert.equal(history.statusCode, 200);
  assert.deepEqual(
    history.json().data.map((m) => m.content),
    ['周五那天到货', '到哪了？'],
  );
  for (const [i, msg] of history.json().data.entries()) {
    const job = submit.mock.calls[i].arguments[0];
    assert.match(job.reply_message_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(job, {
      session_id,
      provider: i === 0 ? 'openai' : 'qwen',
      user_message_id: msg.id,
      prompt: msg.content,
      reply_message_id: job.reply_message_id,
    });
  }
  const storage = app.get(require('@yt-agent/storage').ObjectStorage);
  const data = Buffer.from('金额,100');
  t.mock.method(storage, 'key', () => 'test/' + session_id);
  t.mock.method(storage, 'upload', async () => ({ url: 'https://example.invalid/put', headers: {} }));
  t.mock.method(storage, 'size', async () => data.length);
  t.mock.method(storage, 'get', async () => data);
  t.mock.method(storage, 'accessUrl', async () => 'https://example.invalid/get');
  const prepare = await app.inject({
    method: 'POST',
    url: base + '/' + session_id + '/attachments',
    payload: { files: [{ name: '运费.csv', size: data.length }] },
  });
  assert.equal(prepare.statusCode, 201);
  const [attachment] = prepare.json().data;
  const withFile = await app.inject({
    method: 'POST',
    url: base + '/' + session_id + '/runs',
    payload: { prompt: '分析', attachments: [attachment.id] },
  });
  assert.equal(withFile.statusCode, 202);
  const job = submit.mock.calls[2].arguments[0];
  assert.equal(job.has_attachments, true);
  assert.equal(job.attachments, undefined);
  const filePath = '/messages/' + job.user_message_id + '/attachments/0';
  const file = await app.inject({ method: 'GET', url: base + '/' + session_id + filePath });
  assert.equal(file.statusCode, 302);
  assert.equal(file.headers.location, 'https://example.invalid/get');
  assert.equal((await app.inject({ method: 'GET', url: base + '/' + other_id + filePath })).statusCode, 404);
  const chats = await app.inject({ method: 'GET', url: base + '/chats' });
  assert.deepEqual(
    chats.json().data.filter((c) => c.session_id === session_id),
    [{ session_id, title: '周五那天到货' }],
  );
  assert.equal((await app.inject({ method: 'GET', url: base + '/' + other_id + '/messages' })).statusCode, 404);
  for (const method of ['GET', 'POST']) {
    assert.equal((await app.inject({ method, url: base + '/' + session_id + '/branches' })).statusCode, 404);
  }
});

test('删除聊天仅清理当前用户指定的会话、消息和 Pi 节点', async (t) => {
  const { randomUUID } = require('node:crypto');
  const { DataSource } = require('typeorm');
  const db = app.get(DataSource);
  const base = API_PREFIX + '/sessions';
  const create = async () => (await app.inject({ method: 'POST', url: base })).json().data.id;
  const remove = (id) => app.inject({ method: 'DELETE', url: base + '/' + id });
  const ids = [await create(), await create(), await create(), await create()];
  const [id, other, foreignUser, foreignTenant] = ids;
  t.after(() =>
    db.transaction(async (tx) => {
      for (const table of ['messages', 'session_entries', 'sessions']) {
        const column = table === 'sessions' ? 'id' : 'session_id';
        await tx.query(`DELETE FROM agent.${table} WHERE ${column} = ANY($1::uuid[])`, [ids]);
      }
    }),
  );
  await db.query('UPDATE agent.sessions SET principal_id=$2 WHERE id=$1', [foreignUser, randomUUID()]);
  await db.query('UPDATE agent.sessions SET tenant_id=$2 WHERE id=$1', [foreignTenant, randomUUID()]);
  for (const session of [id, other]) {
    await db.query(
      `INSERT INTO agent.session_entries(session_id, payload)
      VALUES ($1, '{"id":"e1"}'), ($1, '{"id":"e2","parentId":"e1"}')`,
      [session],
    );
    await db.query(
      `INSERT INTO agent.messages(session_id, role, content, pi_entry_id)
      VALUES ($1, 'user', '提问', 'e1'), ($1, 'assistant', '回复', 'e2')`,
      [session],
    );
    await db.query("UPDATE agent.sessions SET leaf_entry_id='e2' WHERE id=$1", [session]);
  }
  assert.equal((await remove('invalid')).statusCode, 400);
  // 不区分会话不存在和不属于当前用户，末尾校验其他用户的数据仍然存在。
  for (const session of [foreignUser, foreignTenant, randomUUID()]) {
    assert.equal((await remove(session)).statusCode, 204);
  }
  await db.query("UPDATE agent.sessions SET run_lease_id=$2, run_expires_at=now()+interval '1 minute' WHERE id=$1", [
    id,
    randomUUID(),
  ]);
  const conflict = await remove(id);
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().message, '该聊天正在排队或回复中，请稍后再删除');
  await db.query("UPDATE agent.sessions SET run_expires_at=now()-interval '1 minute' WHERE id=$1", [id]);
  const response = await remove(id);
  assert.equal(response.statusCode, 204, response.body);
  const repeated = await remove(id);
  assert.equal(repeated.statusCode, 204);
  assert.equal(repeated.body, '');
  for (const table of ['messages', 'session_entries']) {
    const rows = await db.query(`SELECT session_id FROM agent.${table} WHERE session_id=ANY($1::uuid[])`, [ids]);
    assert.deepEqual(
      rows.map((row) => row.session_id),
      [other, other],
    );
  }
  const rows = await db.query('SELECT id FROM agent.sessions WHERE id=ANY($1::uuid[])', [ids]);
  assert.deepEqual(rows.map((row) => row.id).sort(), ids.slice(1).sort());
});
