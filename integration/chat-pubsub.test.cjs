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

test('Pub/Sub 仅推送实时预览，跨会话拒绝，断线重连从数据库读取完整回复', { timeout: 35000 }, async () => {
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const redis = docker('run', '-d', '--rm', '-p', '127.0.0.1::6379', 'redis:8.8.1-alpine');
  const tenant = 'sse-test-' + randomUUID();
  const gate = Promise.withResolvers();
  let api, worker, db;
  const full = '收到，按周五到货安排。';
  const model = createServer(async (req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason = null) =>
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    send({ role: 'assistant', content: '收到' });
    await gate.promise;
    send({ content: '，按周五到货安排。' }, 'stop');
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

    // 新连接错过首段，不能把后半句话当作独立预览。
    const second = events(await get(stream));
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
    assert.deepEqual(late, [{ type: 'state', state: 'completed' }]);
    assert.deepEqual(remaining.at(-1), late[0]);
    assert.deepEqual(await Array.fromAsync(events(await get(stream))), late);
    const rows = await db.query("SELECT content FROM agent.messages WHERE session_id=$1 AND role='assistant'", [
      chat.id,
    ]);
    assert.deepEqual(rows, [{ content: full }]);
    const history = await (await get(base + '/' + chat.id + '/messages')).json();
    assert.equal(history.data.at(-1).content, full);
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
