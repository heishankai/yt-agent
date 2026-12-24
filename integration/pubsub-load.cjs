const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { AsyncLocalStorage } = require('node:async_hooks');
const { get } = require('node:http');
const apiRequire = createRequire(resolve(__dirname, '../apps/agent-api/package.json'));
const workerRequire = createRequire(resolve(__dirname, '../apps/agent-worker/package.json'));
const users = Number(process.argv[2] || 1000);
const rounds = Number(process.argv[3] || 90);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const gate = Promise.withResolvers();
const sessions = new Map(Array.from({ length: users }, (_, i) => [randomUUID(), 'u' + i]));
const active = new Map();
const latency = [];
let startedAt = 0,
  connected = 0,
  delivered = 0,
  completed = 0,
  interrupted = 0,
  mismatched = 0,
  missing = 0;
const chunk = (owner, i) => owner + '/' + i + ' ';
const percentile = (v, p) => (v.length ? v[Math.ceil(v.length * p) - 1] : null);

/**
 * 用真实的 HTTP 连接解析 SSE 帧，分别核对增量正文和最终任务状态。
 * @param url 订阅地址。
 * @param owner 本次测试会话的模拟用户。
 * @returns 连接关闭时完成的 Promise。
 */
function listen(url, owner) {
  const full = Array.from({ length: rounds }, (_, i) => chunk(owner, i)).join('');
  return new Promise((resolve, reject) => {
    const req = get(url, { agent: false, headers: { 'x-test-owner': owner } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      let buffer = '',
        text = '',
        done = false;
      connected++;
      res.setEncoding('utf8');
      res.on('data', (data) => {
        buffer += data;
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (frame.startsWith(':')) continue;
          const [name, payload] = frame.split('\n');
          const body = JSON.parse(payload.slice(6));
          if (name === 'event: delta') {
            if (!text) latency.push(Date.now() - startedAt);
            text += body.delta;
            delivered++;
          } else if (name === 'event: state' && body.state === 'completed') {
            done = true;
            completed++;
          }
        }
      });
      res.on('error', reject);
      res.on('end', () => {
        if (!done) interrupted++;
        if (text !== full) missing++;
        if (!full.startsWith(text)) mismatched++;
        resolve();
      });
    });
    req.setTimeout(45000, () => req.destroy(new Error('SSE timeout')));
    req.on('error', reject);
  });
}

/**
 * 测试使用隔离 Redis、实际 Nest 控制器和 BullMQ Worker。
 * 仅在测试进程模拟身份、数据库和模型，禁止把测试身份逻辑复制进业务代码。
 */
async function run() {
  const redis = docker(
    'run',
    '-d',
    '--rm',
    '-p',
    '127.0.0.1::6379',
    'redis:8.8.1-alpine',
    'redis-server',
    '--appendonly',
    'yes',
    '--maxmemory-policy',
    'noeviction',
  );
  const workers = [];
  let api;
  try {
    const connection = { host: '127.0.0.1', port: Number(docker('port', redis, '6379/tcp').split(':').at(-1)) };
    Object.assign(process.env, {
      REDIS_HOST: connection.host,
      REDIS_PORT: String(connection.port),
      BASE_URL: 'http://127.0.0.1:1',
      MODAL: 'local-test',
      API_KEY: 'mock',
      OPENAI_API_KEY: '',
    });
    const { NestFactory, APP_INTERCEPTOR } = apiRequire('@nestjs/core');
    const { FastifyAdapter } = apiRequire('@nestjs/platform-fastify');
    const { BullModule } = apiRequire('@nestjs/bullmq');
    const { Module } = apiRequire('@nestjs/common');
    const { JobsModule } = apiRequire('./dist/modules/jobs/jobs.module.js');
    const { SessionsService } = apiRequire('./dist/modules/sessions/sessions.service.js');
    const { SessionsController } = apiRequire('./dist/modules/sessions/sessions.controller.js');
    const { ResponseInterceptor } = apiRequire('./dist/common/response/response.interceptor.js');
    const { AgentRunProcessor } = workerRequire('./dist/agent-run.processor.js');
    const { SessionRunService } = workerRequire('./dist/session-run.service.js');
    const { AGENT_RUN_QUEUE } = workerRequire('@yt-agent/queue');
    const options = { logger: false, abortOnError: false };
    const identity = new AsyncLocalStorage();
    const store = {
      async getById(id, owner) {
        if (!sessions.has(id) || sessions.get(id) !== owner.principal_id) throw new Error('owner mismatch');
        return { id };
      },
      async enqueueRun(id, owner, enqueue) {
        await this.getById(id, owner);
        return enqueue(id);
      },
      async saveUserMessage(id, owner, prompt) {
        await this.getById(id, owner);
        return { id: randomUUID(), session_id: id, content: prompt };
      },
    };
    class ApiModule {}
    Module({
      imports: [BullModule.forRoot({ connection }), JobsModule],
      controllers: [SessionsController],
      providers: [
        { provide: SessionsService, useValue: store },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
      ],
    })(ApiModule);
    const adapter = new FastifyAdapter({ forceCloseConnections: true });
    adapter.getInstance().addHook('onRequest', (req, _res, next) => identity.run(req.headers['x-test-owner'], next));
    api = await NestFactory.create(ApiModule, adapter, options);
    api.get(SessionsController).getOwner = () => ({ tenant_id: 'load-test', principal_id: identity.getStore() });
    api.setGlobalPrefix('yt-agent/api');
    await api.listen(0, '127.0.0.1');
    const base = (await api.getUrl()) + '/yt-agent/api/sessions';
    const model = {
      async run({ session_id, prompt }, onStart, write) {
        if (prompt !== sessions.get(session_id)) throw new Error('crossed session');
        onStart();
        active.set(prompt, write);
        await gate.promise;
        return Array.from({ length: rounds }, (_, i) => chunk(prompt, i)).join('');
      },
    };
    const workerBull = workerRequire('@nestjs/bullmq').BullModule;
    class WorkerModule {}
    workerRequire('@nestjs/common').Module({
      imports: [workerBull.forRoot({ connection }), workerBull.registerQueue({ name: AGENT_RUN_QUEUE })],
      providers: [
        AgentRunProcessor,
        workerRequire('./dist/reply-stream.js').ReplyPublisher,
        { provide: SessionRunService, useValue: model },
      ],
    })(WorkerModule);
    const slots = workerRequire('@yt-agent/config').workerConfig().concurrency;
    for (let i = 0; i < Math.ceil(users / slots); i++) {
      const worker = await NestFactory.createApplicationContext(WorkerModule, options);
      workers.push(worker);
      const runner = worker.get(AgentRunProcessor).worker;
      if (runner.concurrency !== slots) throw new Error('Worker 并发配置与测试不一致');
      await runner.waitUntilReady();
    }
    const begin = Date.now();
    console.log('test ready', { api: base, redis: connection.port });
    const open = [];
    let failure;
    const entries = [...sessions];
    for (let i = 0; i < entries.length; i += 40) {
      await Promise.all(
        entries.slice(i, i + 40).map(async ([id, owner]) => {
          const url = base + '/' + id + '/runs';
          const post = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-test-owner': owner },
            body: JSON.stringify({ prompt: owner }),
          });
          if (post.status !== 202) throw new Error('POST ' + post.status);
          const { data } = await post.json();
          open.push(
            listen(url + '/' + data.job_id + '/stream', owner).catch((e) => {
              failure = e;
            }),
          );
        }),
      );
      while (connected < Math.min(i + 40, users)) {
        if (failure) throw failure;
        if (Date.now() - begin > 30000) throw new Error('connect timeout ' + connected);
        await delay(10);
      }
    }
    while (active.size < users || connected < users) {
      if (failure) throw failure;
      if (Date.now() - begin > 30000)
        throw new Error('startup timeout ' + JSON.stringify({ active: active.size, connected }));
      await delay(20);
    }
    startedAt = Date.now();
    console.log(
      JSON.stringify({
        users,
        slots,
        workers: workers.length,
        active: active.size,
        connected,
        setup_ms: startedAt - begin,
      }),
    );
    for (let i = 0; i < rounds; i++) {
      const wait = startedAt + (i * 1000) / 30 - Date.now();
      if (wait > 0) await delay(wait);
      for (const [owner, write] of active) write(chunk(owner, i));
    }
    const generated_ms = Date.now() - startedAt;
    gate.resolve();
    await Promise.all(open);
    if (failure) throw failure;
    latency.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        users,
        rounds,
        generated_ms,
        elapsed_ms: Date.now() - startedAt,
        with_delta: latency.length,
        delivered,
        completed,
        interrupted,
        mismatched,
        missing,
        p50_ms: percentile(latency, 0.5),
        p95_ms: percentile(latency, 0.95),
        p99_ms: percentile(latency, 0.99),
      }),
    );
    const cli = (...args) => docker('exec', redis, 'redis-cli', '--raw', ...args);
    if (cli('--scan', '--pattern', 'yt-agent:reply:*') || cli('PUBSUB', 'CHANNELS', 'yt-agent:reply:*')) {
      throw new Error('结束后应清理全部临时频道，不应写入临时回复键');
    }
    if (completed !== users || interrupted || mismatched || missing) process.exitCode = 1;
  } finally {
    gate.resolve();
    try {
      api?.getHttpServer().closeAllConnections();
      await Promise.all(workers.map((w) => w.close()));
      await api?.close();
    } finally {
      docker('stop', '-t', '2', redis);
    }
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
