import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Sandbox, Template } from 'e2b';

const name = 'yt-agent-office-v3';
const image = 'ghcr.io/example/yt-agent-office-v2:20261225';
process.env.FC_SANDBOX_API_KEY = 'offline-key';
process.env.GHCR_USERNAME = 'example';
process.env.GHCR_TOKEN = 'offline-token';

test('从指定版本的私有镜像构建，不更新同名模板', async (t) => {
  process.argv = ['node', 'template.mjs', name, image];
  const exists = t.mock.method(Template, 'exists', async () => false);
  const build = t.mock.method(Template, 'buildInBackground', async () => ({
    templateId: 'test-v3',
    buildId: 'build-id',
  }));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/templates/test-v3'));
    requests.push(options.method ?? 'GET');
    if (options.method === 'PATCH') assert.deepEqual(JSON.parse(options.body), { public: false });
    return Response.json({ public: false });
  });
  const logs = t.mock.method(console, 'log', () => {});
  t.mock.method(Template, 'getBuildStatus', async (_, options) => {
    assert.equal(options.logsOffset, 0);
    assert.deepEqual(requests, ['PATCH']);
    return { status: 'ready', logEntries: ['offline-token offline-key https://example.org/signed'] };
  });
  await import('../sandbox-template/template.mjs');
  assert.deepEqual(requests, ['PATCH', 'GET']);
  assert.ok(logs.mock.calls.some(({ arguments: [line] }) => line === '*** *** [URL]'));
  const [source, alias, options] = build.mock.calls[0].arguments;
  assert.equal(alias, name);
  assert.equal(source.baseImage, image);
  assert.equal(source.registryConfig.username, 'example');
  assert.ok(!JSON.stringify(options).includes('offline-token'));
  exists.mock.mockImplementation(async () => true);
  await assert.rejects(import('../sandbox-template/template.mjs?duplicate'), /模板已存在/);
  assert.equal(build.mock.callCount(), 1);
});

test('测速逐个销毁独立实例，验收失败时仍清理并停止', async (t) => {
  process.argv = ['node', 'benchmark.mjs', name, '3'];
  const events = [];
  t.mock.method(Sandbox, 'create', async (template, options) => {
    assert.equal(template, name);
    assert.equal(options.allowInternetAccess, false);
    assert.equal(options.network.allowPublicTraffic, false);
    assert.equal(options.envs, undefined);
    events.push('create');
    return {
      commands: {
        run: async (command) => {
          if (command === 'python3 -V') return;
          assert.match(command, /read_excel/);
          if (events.length > 1) throw new Error('验收失败');
          return { stdout: '{"excel_ms":1}' };
        },
      },
      kill: async () => events.push('kill'),
    };
  });
  await assert.rejects(import('../sandbox-template/benchmark.mjs'), /验收失败/);
  assert.deepEqual(events, ['create', 'kill', 'create', 'kill']);
});

test('恢复查询只读，短暂断线后仍跟踪同一次构建，无需仓库凭据', async (t) => {
  process.argv = ['node', 'template.mjs', '--watch', 'test-v3', 'build-id'];
  const token = process.env.GHCR_TOKEN;
  delete process.env.GHCR_TOKEN;
  t.after(() => {
    process.env.GHCR_TOKEN = token;
  });
  const create = t.mock.method(Template, 'buildInBackground', assert.fail);
  const logs = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/templates/test-v3'));
    assert.equal(options.method, undefined);
    return Response.json({ public: false });
  });
  let attempts = 0;
  const query = t.mock.method(Template, 'getBuildStatus', async (id, options) => {
    assert.deepEqual(id, { templateId: 'test-v3', buildId: 'build-id' });
    assert.equal(options.logsOffset, 0);
    if (++attempts === 1) throw new TypeError('fetch failed');
    return { status: 'ready', logEntries: ['ghp_example offline-key'] };
  });
  await import('../sandbox-template/template.mjs?resume');
  assert.equal(attempts, 2);
  assert.ok(logs.mock.calls.some(({ arguments: [line] }) => line === '*** ***'));
  query.mock.mockImplementation(async () => {
    throw new Error('offline-key');
  });
  await assert.rejects(
    import('../sandbox-template/template.mjs?unknown'),
    /状态未知（\*\*\*）.*--watch test-v3 build-id/,
  );
  query.mock.mockImplementation(async () => ({ status: 'error', reason: { message: 'timeout' }, logEntries: [] }));
  await assert.rejects(import('../sandbox-template/template.mjs?timeout'), /FC 构建失败：timeout/);
  assert.equal(create.mock.callCount(), 0);
});
