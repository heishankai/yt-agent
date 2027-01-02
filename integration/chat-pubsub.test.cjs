const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { test } = require('node:test');
const apiRequire = createRequire(resolve(__dirname, '../apps/agent-api/package.json'));
const workerRequire = createRequire(resolve(__dirname, '../apps/agent-worker/package.json'));

/**
 * 按 SSE 空行划分事件，允许一个 HTTP 数据块里包含多条事件或半条事件。
 * @param response 真实 HTTP 响应。
 * @returns 按到达顺序解析出的事件。
 */
async function* events(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (frame.startsWith(':')) continue;
      const [event, data] = frame.split('\n');
      yield { type: event.slice(7), ...JSON.parse(data.slice(6)) };
    }
  }
  assert.equal(buffer, '');
}

test('跨会话拒绝订阅，断线重连补齐已生成的正文并继续接收实时回复', { timeout: 35000 }, async (t) => {
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const redis = docker('run', '-d', '--rm', '-p', '127.0.0.1::6379', 'redis:8.8.1-alpine');
  const tenant = 'sse-test-' + randomUUID();
  let gate = Promise.withResolvers();
  let api, worker, db;
  const full = '收到，按周五到货安排。';
  const plan = [
    { step: '查询北京时间', status: 'in_progress' },
    { step: '核对送达日期', status: 'pending' },
  ];
  const preference = '运费按周汇总';
  let requests = 0;
  const model = createServer(async (req, res) => {
    requests++;
    let body = '';
    for await (const chunk of req) body += chunk;
    const last = JSON.parse(body).messages.at(-1);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason = null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    if (last.role === 'user' && last.content[0]?.text === '以后运费按周汇总') {
      const args = { action: 'add', content: preference };
      const call = {
        index: 0,
        id: 'save',
        type: 'function',
        function: { name: 'save_memory', arguments: JSON.stringify(args) },
      };
      send({ role: 'assistant', tool_calls: [call] }, 'tool_calls');
      return res.end('data: [DONE]\n\n');
    }
    if (last.role === 'user' && last.content.at(-1)?.text === '如何汇总？') {
      send({ role: 'assistant', content: body.includes(preference) ? '每周' : '未指定' }, 'stop');
      return res.end('data: [DONE]\n\n');
    }
    if (last.role === 'user' && last.content[0]?.text === '现在几点？') {
      const update = {
        index: 0,
        id: 'plan',
        type: 'function',
        function: { name: 'update_plan', arguments: JSON.stringify({ plan }) },
      };
      const call = { index: 1, id: 'clock', type: 'function', function: { name: 'get_current_time', arguments: '{}' } };
      send({ role: 'assistant', tool_calls: [update, call] }, 'tool_calls');
      return res.end('data: [DONE]\n\n');
    }
    if (last.role === 'tool') {
      await gate.promise;
      send({ role: 'assistant', content: last.content.includes('北京时间') ? '时间已确认' : '未收到时间' }, 'stop');
      return res.end('data: [DONE]\n\n');
    }
    send({ role: 'assistant', content: '收到' });
    await gate.promise;
    send({ content: '，按周五到货安排。' }, 'stop');
    res.write('data: {"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":12,"total_tokens":42}}\n\n');
    res.end('data: [DONE]\n\n');
  });
  try {
    await new Promise((done) => model.listen(0, '127.0.0.1', done));
    Object.assign(process.env, {
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: docker('port', redis, '6379/tcp').split(':').at(-1),
      DEV_TENANT_ID: tenant,
      DEV_PRINCIPAL_ID: 'sse-owner',
      BASE_URL: 'http://127.0.0.1:' + model.address().port + '/v1',
      API_KEY: 'local-test',
      OPENAI_API_KEY: '',
      MODAL: 'local-test',
    });
    const { NestFactory } = apiRequire('@nestjs/core');
    const { FastifyAdapter } = apiRequire('@nestjs/platform-fastify');
    const { API_PREFIX } = apiRequire('@yt-agent/constants');
    const { DataSource } = apiRequire('typeorm');
    const options = { logger: false, abortOnError: false };
    api = await NestFactory.create(
      apiRequire('./dist/app.module.js').AppModule,
      new FastifyAdapter({ forceCloseConnections: true }),
      options,
    );
    api.setGlobalPrefix(API_PREFIX);
    await api.listen(0, '127.0.0.1');
    db = api.get(DataSource);
    const base = (await api.getUrl()) + API_PREFIX + '/sessions';
    const get = (url) => fetch(url, { signal: AbortSignal.timeout(10000) });
    const post = async (url, body = {}) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.ok(response.ok);
      return (await response.json()).data;
    };
    const chat = await post(base);
    const other = await post(base);
    const { job_id } = await post(base + '/' + chat.id + '/runs', { prompt: '周五那天到货' });
    const url = base + '/' + chat.id + '/runs/' + job_id;
    const stream = url + '/stream';
    const wrong = await get(base + '/' + other.id + '/runs/' + job_id + '/stream');
    assert.equal(wrong.status, 404);
    assert.equal((await wrong.json()).success, false);
    process.env.DEV_PRINCIPAL_ID = 'another-user';
    const denied = await get(stream);
    assert.equal(denied.status, 404);
    assert.equal((await denied.json()).success, false);
    process.env.DEV_PRINCIPAL_ID = 'sse-owner';

    // 先订阅再启动 Worker，验证排队期间创建的连接也能跟随任务。
    const first = events(await get(stream));
    assert.equal((await first.next()).value.state, 'waiting');
    const mirror = events(await get(stream));
    assert.equal((await mirror.next()).value.state, 'waiting');
    worker = await NestFactory.createApplicationContext(workerRequire('./dist/app.module.js').AppModule, options);
    for (const listener of [first, mirror]) {
      let packet = (await listener.next()).value;
      if (packet.state === 'active') packet = (await listener.next()).value;
      assert.deepEqual(packet, { type: 'delta', delta: '收到' });
    }
    assert.equal((await (await get(url)).json()).data.state, 'active');
    await first.return();

    // 刷新后从历史消息定位原任务，先恢复首段，再接收后续增量。
    const pendingHistory = await (await get(base + '/' + chat.id + '/messages')).json();
    assert.deepEqual(pendingHistory.data.at(-1).run, { job_id, provider: 'qwen', stopping: false });
    const second = events(await get(stream));
    assert.deepEqual((await second.next()).value, { type: 'delta', delta: '收到' });
    assert.equal((await second.next()).value.state, 'active');
    gate.resolve();
    const [remaining, late] = await Promise.all([Array.fromAsync(mirror), Array.fromAsync(second)]);
    assert.equal(
      '收到' +
        remaining
          .filter((e) => e.type === 'delta')
          .map((e) => e.delta)
          .join(''),
      full,
    );
    assert.deepEqual(late, remaining);
    assert.deepEqual(late.at(-1), { type: 'state', state: 'completed' });
    assert.deepEqual(await Array.fromAsync(events(await get(stream))), [late.at(-1)]);
    const rows = await db.query("SELECT content FROM agent.messages WHERE session_id=$1 AND role='assistant'", [
      chat.id,
    ]);
    assert.deepEqual(rows, [{ content: full }]);
    const history = await (await get(base + '/' + chat.id + '/messages')).json();
    assert.equal(history.data.at(-1).content, full);

    await t.test('准备失败退回队列，写入回滚后仅重试保存，重复提交不重复记账', async (t) => {
      const { SessionRunService } = workerRequire('./dist/session-run.service.js');
      const service = worker.get(SessionRunService);
      const fail = () => {
        throw Object.assign(new Error('模拟临时断线'), { code: 'ECONNRESET' });
      };
      const prepare = t.mock.method(service, 'lockSession');
      prepare.mock.mockImplementationOnce(fail);
      const save = t.mock.method(service, 'saveMessages');
      save.mock.mockImplementationOnce(fail);
      const followup = await post(base + '/' + chat.id + '/runs', { prompt: '继续' });
      const retryStream = await get(base + '/' + chat.id + '/runs/' + followup.job_id + '/stream');
      const frames = await Array.fromAsync(events(retryStream));
      assert.equal(frames.at(-1).state, 'completed');
      assert.equal(prepare.mock.callCount(), 2);
      assert.equal(save.mock.callCount(), 2);
      assert.equal(requests, 2);
      const usageUrl = base + '/' + chat.id + '/usage';
      const { turns, total } = (await (await get(usageUrl)).json()).data;
      assert.deepEqual(
        turns.map((row) => row.total_tokens),
        [42, 42],
      );
      assert.equal(total.total_tokens, 84);
      const latest = (await (await get(base + '/' + chat.id + '/messages')).json()).data;
      assert.deepEqual(
        latest.filter((m) => m.usage).map((m) => m.id),
        [turns.at(-1).reply_message_id],
      );
      assert.equal(latest.at(-1).usage.total_tokens, 42);
      assert.equal(latest.at(-1).usage.auto_compaction, true);
      const usage = (await (await get(base + '/usage')).json()).data;
      assert.deepEqual(usage.total, total);
      assert.deepEqual(usage.models, [{ ...total, provider: 'qwen', model_id: 'local-test' }]);
      process.env.DEV_PRINCIPAL_ID = 'another-user';
      assert.equal((await get(usageUrl)).status, 404);
      assert.deepEqual((await (await get(base + '/usage')).json()).data.models, []);
      process.env.DEV_PRINCIPAL_ID = 'sse-owner';
      assert.equal((await fetch(base + '/' + chat.id, { method: 'DELETE' })).status, 204);
      assert.deepEqual((await (await get(base + '/usage')).json()).data.models, []);
    });

    await t.test('Pi 计划与工具进度可在刷新后恢复，最终正文不混入工具状态', async (t) => {
      gate = Promise.withResolvers();
      t.after(gate.resolve);
      const session = await post(base);
      const runs = base + '/' + session.id + '/runs';
      const job = await post(runs, { prompt: '现在几点？' });
      const url = runs + '/' + job.job_id + '/stream';
      const live = events(await get(url));
      const progress = [];
      let preview;
      for await (const frame of live) {
        if (frame.plan) preview = frame.plan;
        if (frame.tools) progress.push(...frame.tools);
        if (progress.at(-1)?.status === 'completed') break;
      }
      assert.deepEqual(preview, plan);
      assert.deepEqual(
        progress.map(({ tool_call_id, label, status }) => ({ tool_call_id, label, status })),
        [
          { tool_call_id: 'clock', label: '查询当前时间', status: 'running' },
          { tool_call_id: 'clock', label: '查询当前时间', status: 'completed' },
        ],
      );
      const resumed = events(await get(url));
      assert.deepEqual((await resumed.next()).value, { type: 'delta', delta: '', tools: progress, plan });
      gate.resolve();
      const frames = await Array.fromAsync(resumed);
      assert.equal(frames.map((frame) => frame.delta).join(''), '时间已确认');
      assert.equal(frames.at(-1).state, 'completed');
      const history = await (await get(base + '/' + session.id + '/messages')).json();
      assert.equal(history.data.at(-1).content, '时间已确认');
      assert.deepEqual(history.data.at(-1).execution.plan, plan);
    });

    await t.test('自然表达自动保存，跨会话可用，并发撤销只生效一次', async () => {
      const ask = async (prompt) => {
        const session = await post(base);
        const url = base + '/' + session.id;
        const job = await post(url + '/runs', { prompt });
        const frames = await Array.fromAsync(events(await get(url + '/runs/' + job.job_id + '/stream')));
        assert.equal(frames.at(-1).state, 'completed');
        return (await (await get(url + '/messages')).json()).data.at(-1);
      };
      const list = async () => (await (await get(base + '/memories')).json()).data;
      const reply = await ask('以后运费按周汇总');
      const [saved] = await list();
      assert.equal(saved.content, preference);
      assert.deepEqual(reply.execution.memory_event, { action: 'saved', id: saved.id });
      assert.equal((await ask('如何汇总？')).content, '每周');
      const undo = () =>
        fetch(base + '/' + reply.session_id + '/messages/' + reply.id + '/memory/undo', { method: 'POST' }).then(
          (r) => r.status,
        );
      assert.deepEqual((await Promise.all([undo(), undo()])).sort(), [204, 409]);
      assert.deepEqual(await list(), []);
      assert.equal((await ask('如何汇总？')).content, '未指定');
    });

    // 收到停止确认后，原有预览连接和新连接都应正常结束。
    gate = Promise.withResolvers();
    const runs = base + '/' + other.id + '/runs';
    const pending = await post(runs, { prompt: '取消这次回复' });
    const run = runs + '/' + pending.job_id;
    const frames = [];
    for await (const frame of events(await get(run + '/stream'))) {
      frames.push(frame);
      if (frame.state === 'active') await post(run + '/cancel');
    }
    assert.deepEqual(frames.at(-1), { type: 'state', state: 'cancelled' });
    assert.deepEqual(await Array.fromAsync(events(await get(run + '/stream'))), [frames.at(-1)]);
    const cli = (...args) => docker('exec', redis, 'redis-cli', '--raw', ...args);
    assert.equal(cli('--scan', '--pattern', 'yt-agent:reply:*'), '');
    assert.equal(cli('PUBSUB', 'CHANNELS', 'yt-agent:reply:*'), '');
  } finally {
    gate.resolve();
    try {
      await worker?.close();
      if (db)
        await db.transaction(async (tx) => {
          for (const table of ['messages', 'session_entries']) {
            await tx.query(
              'DELETE FROM agent.' + table + ' WHERE session_id IN (SELECT id FROM agent.sessions WHERE tenant_id=$1)',
              [tenant],
            );
          }
          await tx.query('DELETE FROM agent.memories WHERE tenant_id=$1', [tenant]);
          await tx.query('DELETE FROM agent.sessions WHERE tenant_id=$1', [tenant]);
        });
    } finally {
      try {
        api?.getHttpServer().closeAllConnections();
        await api?.close();
        model.closeAllConnections();
        model.close();
      } finally {
        docker('stop', redis);
      }
    }
  }
});
