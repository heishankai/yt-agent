const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const apiRequire = createRequire(resolve(__dirname, '../apps/agent-api/package.json'));
const workerRequire = createRequire(resolve(__dirname, '../apps/agent-worker/package.json'));

async function waitFor(check, description) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(30);
  }
  assert.fail('超时：' + description);
}

// 收到模型请求时记录上下文；由测试决定哪一轮可以回复。
async function controlledModel() {
  const histories = new Map();
  const gates = new Map();
  let draining = false;
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(body));
    const content = messages.filter((message) => message.role === 'user').at(-1).content;
    const prompt = typeof content === 'string' ? content : content.map((part) => part.text).join('');
    histories.set(prompt, messages);
    if (!draining) await new Promise((resolve) => gates.set(prompt, resolve));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = { role: 'assistant', content: '已答-' + prompt };
    res.end(
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n',
    );
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/v1',
    histories,
    release(prompt) {
      gates.get(prompt)();
    },
    drain() {
      draining = true;
      for (const release of gates.values()) release();
    },
    close() {
      return new Promise((done) => server.close(done));
    },
  };
}

test('每位用户最多同时运行五个聊天，同一聊天的追问等待上一轮提交', async (t) => {
  // 独立的 Redis 让测试使用真实的 API 和 Worker 启动模块，同时隔离开发队列。
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const redis = docker('run', '-d', '--rm', '-p', '127.0.0.1::6379', 'redis:8.8.1-alpine');
  const tenant = 'concurrency-test-' + randomUUID();
  const workers = [];
  let model, api, db;
  try {
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = docker('port', redis, '6379/tcp').split(':').at(-1);
    process.env.DEV_TENANT_ID = tenant;
    model = await controlledModel();
    Object.assign(process.env, { BASE_URL: model.url, API_KEY: 'test', MODAL: 'local-test' });

    const { NestFactory } = apiRequire('@nestjs/core');
    const { FastifyAdapter } = apiRequire('@nestjs/platform-fastify');
    const { API_PREFIX } = apiRequire('@yt-agent/constants');
    const { DataSource } = apiRequire('typeorm');
    const options = { logger: false, abortOnError: false };
    api = await NestFactory.create(apiRequire('./dist/app.module.js').AppModule, new FastifyAdapter(), options);
    api.setGlobalPrefix(API_PREFIX);
    await api.init();
    db = api.get(DataSource);

    const events = [];
    const capture = (message) => events.push(JSON.parse(message));
    const { JobsService } = apiRequire('./dist/modules/jobs/jobs.service.js');
    t.mock.method(api.get(JobsService).logger, 'log', capture);
    const { AgentRunProcessor } = workerRequire('./dist/agent-run.processor.js');
    for (let i = 0; i < 2; i++) {
      const app = await NestFactory.createApplicationContext(workerRequire('./dist/app.module.js').AppModule, options);
      workers.push(app);
      const processor = app.get(AgentRunProcessor);
      t.mock.method(processor.logger, 'log', capture);
      const worker = processor.worker;
      assert.ok(worker.concurrency >= 5, '默认 Worker 应允许同一用户同时运行五个聊天');
      // 测试提供八个全局名额，确保能区分个人额度、跨 Worker 共享和全局容量。
      worker.concurrency = 4;
      await worker.waitUntilReady();
    }

    async function request(owner, method, path, payload, expectedStatus) {
      // 当前 API 从开发身份读取归属，依次切换请求身份。
      process.env.DEV_PRINCIPAL_ID = owner;
      const res = await api.inject({ method, url: API_PREFIX + '/sessions' + path, payload });
      assert.equal(res.statusCode, expectedStatus, res.body);
      return res.json().data;
    }
    const createChat = async (owner) => (await request(owner, 'POST', '', {}, 201)).id;
    const send = async (owner, chat, prompt) =>
      (await request(owner, 'POST', '/' + chat + '/runs', { prompt }, 202)).job_id;
    const status = async (owner, chat, job) =>
      (await request(owner, 'GET', '/' + chat + '/runs/' + job, undefined, 200)).state;
    const waitForModel = (prompt) => waitFor(() => model.histories.has(prompt), prompt + ' 应进入模型');

    const chats = [];
    for (let i = 1; i <= 5; i++) {
      const chat = await createChat('甲');
      chats.push(chat);
      await send('甲', chat, 'A' + i);
    }
    for (let i = 1; i <= 5; i++) await waitForModel('A' + i);

    const sixth = await createChat('甲');
    const extra = await send('甲', sixth, 'A6');
    const followup = await send('甲', chats[0], 'A1追问');
    const independent = await createChat('乙');
    await send('乙', independent, 'B1');
    await waitForModel('B1');
    for (const [chat, job, prompt] of [
      [sixth, extra, 'A6'],
      [chats[0], followup, 'A1追问'],
    ]) {
      assert.deepEqual(
        events.filter((e) => e.job_id === job).map((e) => e.event),
        ['prompt.queued'],
      );
      assert.equal(model.histories.has(prompt), false, prompt + ' 提前进入模型');
      const state = await status('甲', chat, job);
      assert.ok(['waiting', 'delayed', 'prioritized'].includes(state), prompt + ' 应在等待，实际为 ' + state);
    }

    model.release('A2');
    await waitForModel('A6');
    model.release('A6');
    await waitFor(
      () => events.some((e) => e.job_id === extra && e.event === 'prompt.reply_saved'),
      '第六个任务应已保存回复',
    );
    const trace = events.filter((e) => e.job_id === extra);
    assert.deepEqual(
      trace.map((e) => e.event),
      ['prompt.queued', 'prompt.started', 'prompt.reply_saved'],
    );
    assert.ok(trace.every((e) => e.session_id === sixth));
    assert.ok(trace[1].since_enqueue_ms >= 0);
    assert.ok(trace[2].execution_ms >= 0);
    assert.equal(model.histories.has('A1追问'), false);
    model.release('A1');
    await waitForModel('A1追问');
    const restored = model.histories.get('A1追问').filter((m) => m.role === 'assistant');
    assert.ok(JSON.stringify(restored).includes('已答-A1'), '追问应读到 A1 已提交的回复');
  } finally {
    model?.drain();
    try {
      await Promise.all(workers.map((worker) => worker.close()));
      if (db)
        await db.transaction(async (tx) => {
          for (const table of ['messages', 'session_entries']) {
            await tx.query(
              'DELETE FROM agent.' +
                table +
                ' WHERE session_id IN (SELECT id FROM agent.sessions WHERE tenant_id = $1)',
              [tenant],
            );
          }
          await tx.query('DELETE FROM agent.sessions WHERE tenant_id = $1', [tenant]);
        });
    } finally {
      try {
        await api?.close();
        await model?.close();
      } finally {
        docker('stop', redis);
      }
    }
  }
});
