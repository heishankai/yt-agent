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
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(30);
  }
  assert.fail('超时：' + description);
}

// 收到模型请求时记录上下文；由测试决定哪一轮可以回复。
async function controlledModel() {
  const histories = new Map();
  const disconnected = new Set();
  const gates = new Map();
  let draining = false;
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(body));
    const content = messages.filter((message) => message.role === 'user').at(-1).content;
    const prompt = typeof content === 'string' ? content : content.map((part) => part.text).join('');
    histories.set(prompt, messages);
    res.on('close', () => {
      if (!res.writableEnded) disconnected.add(prompt);
    });
    if (prompt.startsWith('并发沙箱-')) {
      const first = messages.at(-1).role === 'user';
      const call = {
        index: 0,
        id: 'run',
        type: 'function',
        function: { name: 'bash', arguments: '{"command":"pwd"}' },
      };
      const delta = { role: 'assistant', ...(first ? { tool_calls: [call] } : { content: '执行完成' }) };
      const choices = [{ index: 0, delta, finish_reason: first ? 'tool_calls' : 'stop' }];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({ choices }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    if (prompt === '中途停止') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const delta = { role: 'assistant', content: '第一段' };
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
    }
    if (!draining) await new Promise((resolve) => gates.set(prompt, resolve));
    if (res.destroyed) return;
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
    disconnected,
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

test('Worker 并发、跨实例用户限额和同一聊天串行续聊', { timeout: 90000 }, async (t) => {
  // 独立的 Redis 让测试使用真实的 API 和 Worker 启动模块，同时隔离开发队列。
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const redis = docker('run', '-d', '--rm', '-p', '127.0.0.1::6379', 'redis:8.8.1-alpine');
  const tenant = 'concurrency-test-' + randomUUID();
  const workers = [];
  let model, api, db;
  try {
    const instances = process.env.CHAT_LOAD_1000 === '1' ? 10 : 1;
    const total = 100 * instances;
    process.env.WORKER_DB_POOL_SIZE = instances === 1 ? '10' : '4';
    process.env.WORKER_CONCURRENCY = '100';
    process.env.MAX_ACTIVE_CHATS_PER_USER = '5';
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = docker('port', redis, '6379/tcp').split(':').at(-1);
    process.env.DEV_TENANT_ID = tenant;
    process.env.FC_SANDBOX_API_KEY = 'offline';
    model = await controlledModel();
    Object.assign(process.env, { BASE_URL: model.url, API_KEY: 'test', MODAL: 'local-test', OPENAI_API_KEY: '' });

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
    const { SessionRunService } = workerRequire('./dist/session-run.service.js');
    async function startWorker() {
      const app = await NestFactory.createApplicationContext(workerRequire('./dist/app.module.js').AppModule, options);
      workers.push(app);
      const processor = app.get(AgentRunProcessor);
      t.mock.method(processor.logger, 'log', capture);
      t.mock.method(app.get(SessionRunService).logger, 'log', capture);
      const worker = processor.worker;
      await worker.waitUntilReady();
      return worker;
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
    const cancel = (chat, job) => request('停止测试', 'POST', '/' + chat + '/runs/' + job + '/cancel', {}, 202);

    const queuedChat = await createChat('停止测试');
    const queuedJob = await send('停止测试', queuedChat, '排队时停止');
    await request('其他用户', 'POST', '/' + queuedChat + '/runs/' + queuedJob + '/cancel', {}, 404);
    assert.equal((await cancel(queuedChat, queuedJob)).state, 'cancelled');
    assert.equal(await status('停止测试', queuedChat, queuedJob), 'cancelled');

    const first = await startWorker();
    await t.test(`${instances} 个 Worker 同时等待 ${total} 个模型请求，数据库连接均已归还`, async (t) => {
      assert.equal(first.concurrency, 100);
      for (let i = 1; i < instances; i++) await startWorker();
      const pools = workers.map((app) => app.get(DataSource).driver.master);
      const prompts = [];
      const jobs = [];
      for (let i = 0; i < total; i++) {
        const owner = 'load-' + i;
        const chat = await createChat(owner);
        jobs.push({ owner, chat, id: await send(owner, chat, owner) });
        prompts.push(owner);
      }
      // 所有模型请求都停在服务端，任一轮提前完成都会让并发结论失效。
      await waitFor(
        () => prompts.every((prompt) => model.histories.has(prompt)),
        `所有 ${total} 个请求应同时到达模拟模型`,
      );
      await waitFor(
        () => pools.every((pool) => pool.totalCount === pool.idleCount && pool.waitingCount === 0),
        'Worker 应归还数据库连接',
      );
      for (const pool of pools) assert.equal(pool.options.max, Number(process.env.WORKER_DB_POOL_SIZE));
      t.diagnostic(
        JSON.stringify({
          active: prompts.length,
          pool_max_per_worker: pools[0].options.max,
          checked_out: pools.reduce((sum, pool) => sum + pool.totalCount - pool.idleCount, 0),
          waiting: pools.reduce((sum, pool) => sum + pool.waitingCount, 0),
        }),
      );
      const active = await db.query(
        'SELECT id FROM agent.sessions WHERE tenant_id=$1 AND run_expires_at > clock_timestamp()',
        [tenant],
      );
      assert.equal(active.length, prompts.length);
      for (const prompt of prompts) model.release(prompt);
      await waitFor(
        () => events.filter((e) => e.event === 'prompt.reply_saved').length === prompts.length,
        `${total} 条消息全部写入`,
      );
      const [saved] = await db.query(
        `
          SELECT count(*)::int AS replies, count(s.run_lease_id)::int AS leases
          FROM agent.sessions s JOIN agent.messages m ON m.session_id=s.id
          WHERE s.tenant_id=$1 AND m.role='assistant' AND m.content='已答-' || s.principal_id
        `,
        [tenant],
      );
      assert.deepEqual(saved, { replies: total, leases: 0 });
      // 等最后一个任务通知 BullMQ 后，最早完成的任务也应仍可查询。
      for (const { owner, chat, id } of jobs) {
        await waitFor(async () => (await status(owner, chat, id)) === 'completed', owner + ' 完成状态可查');
      }
      while (workers.length > 1) await workers.pop().close();
    });

    // 每个实例只有四个名额，五个同用户任务必须跨实例才能同时执行。
    first.concurrency = 4;
    const second = await startWorker();
    second.concurrency = 4;

    await t.test('同一用户三个会话和另外两位用户按需创建五个独立沙箱，执行结束各自销毁', async (t) => {
      const adapterRequire = createRequire(resolve(__dirname, '../packages/pi-adapter/package.json'));
      const { Sandbox } = adapterRequire('e2b');
      const { promise, resolve: finish } = Promise.withResolvers();
      const running = new Set();
      const killed = [];
      const create = t.mock.method(Sandbox, 'create', async () => {
        const id = randomUUID();
        return {
          commands: {
            async run(command, options) {
              running.add(id);
              await promise;
              options.onStdout(id);
              return { exitCode: 0 };
            },
          },
          async kill() {
            killed.push(id);
            return true;
          },
        };
      });
      const jobs = [];
      try {
        for (const owner of ['甲', '甲', '甲', '乙', '丙']) {
          const chat = await createChat(owner);
          const prompt = '并发沙箱-' + jobs.length;
          jobs.push({ owner, chat, prompt, id: await send(owner, chat, prompt) });
        }
        await waitFor(() => running.size === jobs.length, '五个沙箱都应在第一个任务结束前进入执行');
        assert.equal(killed.length, 0);
      } finally {
        finish();
      }
      const outputs = new Set();
      for (const { owner, chat, prompt, id } of jobs) {
        await waitFor(async () => (await status(owner, chat, id)) === 'completed', '沙箱任务应已完成');
        outputs.add(model.histories.get(prompt).at(-1).content);
      }
      assert.equal(create.mock.callCount(), jobs.length);
      assert.deepEqual(outputs, running);
      assert.equal(killed.length, jobs.length);
      assert.deepEqual(new Set(killed), running);
    });

    await t.test('停止会断开模型请求、保留已生成的正文、释放执行权并允许继续提问', async () => {
      assert.equal(model.histories.has('排队时停止'), false);
      const owner = '停止测试';
      const chat = await createChat(owner);
      for (const prompt of ['首段前停止', '中途停止', '再次首段前停止']) {
        const job = await send(owner, chat, prompt);
        await waitForModel(prompt);
        if (prompt === '中途停止') {
          await waitFor(
            () => events.some((e) => e.event === 'prompt.first_text_delta' && e.session_id === chat),
            '收到首段',
          );
        }
        await request(owner, 'POST', '/' + queuedChat + '/runs/' + job + '/cancel', {}, 404);
        await cancel(chat, job);
        await waitFor(() => model.disconnected.has(prompt), '模型连接被关闭');
        await waitFor(async () => (await status(owner, chat, job)) === 'cancelled', '任务停止');
        assert.equal((await cancel(chat, job)).state, 'cancelled');
        const [row] = await db.query('SELECT run_lease_id FROM agent.sessions WHERE id = $1', [chat]);
        assert.equal(row.run_lease_id, null);
      }
      const messages = await request(owner, 'GET', '/' + chat + '/messages', undefined, 200);
      assert.deepEqual(
        messages.map((m) => m.content),
        ['首段前停止', '中途停止', '第一段', '再次首段前停止'],
      );
      const next = await send(owner, chat, '继续');
      await waitForModel('继续');
      assert.ok(JSON.stringify(model.histories.get('继续')).includes('第一段'));
      model.release('继续');
      await waitFor(async () => (await status(owner, chat, next)) === 'completed', '继续提问');
      assert.equal((await cancel(chat, next)).state, 'completed');
    });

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
      await waitFor(
        async () => ['waiting', 'delayed', 'prioritized'].includes(await status('甲', chat, job)),
        prompt + ' 应在等待',
      );
    }

    // 其他标签页删除排队或生成中的聊天时，原任务应能正常完成。
    await request('甲', 'DELETE', '/' + sixth, undefined, 409);
    await request('甲', 'DELETE', '/' + chats[1], undefined, 409);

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
