import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Sandbox, CommandExitError, TimeoutError } from 'e2b';
import { sandboxConfig } from '@yt-agent/config';
import { withPiSession, runPromptWithSession } from '../dist/index.js';

process.env.BASE_URL = 'http://127.0.0.1:1/v1';
process.env.MODAL = 'offline';
process.env.API_KEY = 'host-secret';

function fixture(t) {
  const files = new Map();
  const box = {
    files: {
      makeDir: async () => true,
      exists: async (path) => files.has(path),
      write: async (path, content) => files.set(path, content),
      read: async (path) => new Blob([files.get(path)]).stream(),
    },
    commands: {
      run: async (cmd, opts) => {
        assert.equal(opts.cwd, '/home/user');
        assert.equal(opts.envs, undefined);
        assert.equal(opts.timeoutMs, 60_000);
        opts.onStdout(cmd);
        return { exitCode: 0 };
      },
    },
    kill: t.mock.fn(async () => true),
  };
  const create = t.mock.method(Sandbox, 'create', async () => box);
  const release = t.mock.fn(async () => {});
  const config = sandboxConfig({ FC_SANDBOX_API_KEY: 'test-key' });
  const sandbox = { config, acquire: t.mock.fn(async () => release) };
  const controller = new AbortController();
  const run = (fn) =>
    withPiSession({ provider: 'qwen', sandbox, signal: controller.signal }, async (session) => {
      const call = (name, args) =>
        session.getToolDefinition(name).execute('test', args, controller.signal, undefined, { cwd: '/host' });
      return fn(call, session);
    });
  return { box, create, files, release, run, sandbox, controller };
}

test('普通聊天不申请名额，工具仅开放时间和四个远程操作', async (t) => {
  const { run, create, sandbox } = fixture(t);
  await run(async (call, session) => {
    assert.deepEqual(session.getActiveToolNames().sort(), ['bash', 'edit', 'get_current_time', 'read', 'write']);
    await call('get_current_time', {});
  });
  assert.equal(sandbox.acquire.mock.callCount(), 0);
  assert.equal(create.mock.callCount(), 0);
});

test('并行调用共享一个禁止出网的杭州沙箱，Pi 负责文件编辑和命令结果', async (t) => {
  const { run, create, box, files, release } = fixture(t);
  await run(async (call) => {
    const path = 'data/a.txt';
    const [cmd] = await Promise.all([
      call('bash', { command: 'remote-only' }),
      call('write', { path, content: '100' }),
    ]);
    assert.equal(cmd.content[0].text, 'remote-only');
    assert.equal(files.get('/home/user/data/a.txt'), '100');
    await call('edit', { path, edits: [{ oldText: '100', newText: '300' }] });
    assert.equal((await call('read', { path })).content[0].text, '300');
    box.commands.run = async (_, opts) => {
      opts.onStderr('not found');
      throw new CommandExitError({ exitCode: 2, stderr: 'not found', stdout: '' });
    };
    const fail = await call('bash', { command: 'bad' });
    assert.equal(fail.isError, true);
    assert.match(fail.content[0].text, /not found.*code 2/s);
  });
  assert.equal(create.mock.callCount(), 1);
  const [template, opts] = create.mock.calls[0].arguments;
  assert.equal(template, 'code-interpreter-v1');
  assert.equal(opts.apiUrl, 'https://api.cn-hangzhou.e2b.fc.aliyuncs.com');
  assert.equal(opts.domain, 'cn-hangzhou.e2b.fc.aliyuncs.com');
  assert.equal(opts.secure, true);
  assert.equal(opts.allowInternetAccess, false);
  assert.equal(opts.network.allowPublicTraffic, false);
  assert.equal(opts.envs, undefined);
  assert.equal(opts.timeoutMs, 300_000);
  assert.equal(box.kill.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 1);
});

test('创建失败不回落本地，不泄漏密钥，同轮不重复申请', async (t) => {
  const { run, create, release } = fixture(t);
  create.mock.mockImplementation(async () => {
    throw new Error('test-key');
  });
  await run(async (call) => {
    for (let i = 0; i < 2; i++) {
      await assert.rejects(call('bash', { command: 'pwd' }), { message: /^FC 云沙箱创建失败[^a-z]*$/ });
    }
  });
  assert.equal(create.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 1);
});

test('在创建中停止时仍回收晚到的沙箱，禁止后续执行', async (t) => {
  const { run, create, controller, box, release } = fixture(t);
  create.mock.mockImplementation(async () => {
    controller.abort();
    return box;
  });
  await assert.rejects(
    run((call) => call('bash', { command: 'test' })),
    { name: 'AbortError' },
  );
  assert.equal(box.kill.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 1);
});

test('名额已满不创建实例，不重放整轮会话', async (t) => {
  const { run, create, sandbox } = fixture(t);
  sandbox.acquire.mock.mockImplementation(async () => undefined);
  await assert.rejects(
    run((call) => call('bash', { command: 'true' })),
    /繁忙/,
  );
  assert.equal(create.mock.callCount(), 0);
});

test('超量输出终止实例，禁止续用或重复销毁', async (t) => {
  const { run, box, release } = fixture(t);
  await run(async (call) => {
    await assert.rejects(call('bash', { command: 'x'.repeat(65536) }), /输出超过限制/);
    assert.equal(box.kill.mock.callCount(), 1);
    await assert.rejects(call('read', { path: 'other' }), /已关闭/);
  });
  assert.equal(box.kill.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 1);
});

test('真实 Pi 工具循环只执行远程命令，并通过现有进度回调返回状态', async (t) => {
  const { sandbox, box } = fixture(t);
  const messages = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    messages.push(JSON.parse(body));
    const call = { index: 0, id: 'run', type: 'function', function: { name: 'bash', arguments: '{"command":"pwd"}' } };
    const first = messages.length === 1;
    const delta = { role: 'assistant', ...(first ? { tool_calls: [call] } : { content: '完成' }) };
    const response = { choices: [{ index: 0, delta, finish_reason: first ? 'tool_calls' : 'stop' }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify(response)}\n\ndata: [DONE]\n\n`);
  });
  const original = process.env.BASE_URL;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    process.env.BASE_URL = original;
    server.close();
  });
  process.env.BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  const progress = [];
  const result = await runPromptWithSession('验证远程执行', {
    provider: 'qwen',
    sandbox,
    onTool: (event) => progress.push(event),
  });
  assert.equal(result.text, '完成');
  assert.equal(messages[1].messages.at(-1).content, 'pwd');
  assert.deepEqual(
    progress.map(({ label, status }) => [label, status]),
    [
      ['执行代码', 'running'],
      ['执行代码', 'completed'],
    ],
  );
  assert.doesNotMatch(JSON.stringify([result.snapshot, messages]), /test-key|host-secret/);
  assert.equal(box.kill.mock.callCount(), 1);
});

test('未配密钥只提供时间工具，不启用 Pi 默认的本机工具', async () => {
  await withPiSession({ provider: 'qwen' }, async (session) => {
    assert.deepEqual(session.getActiveToolNames(), ['get_current_time']);
  });
});

test('命令超时后关闭本轮沙箱，清理失败不覆盖原始错误', async (t) => {
  const { box, release, run } = fixture(t);
  t.mock.method(console, 'warn', () => {});
  box.commands.run = async (_, { signal, timeoutMs }) => {
    assert.equal(timeoutMs, 120_000);
    assert.equal(signal.aborted, false);
    throw new TimeoutError('test-key');
  };
  box.kill.mock.mockImplementation(async () => {
    throw new Error('test-key');
  });
  await assert.rejects(
    run((call) => call('bash', { command: 'slow', timeout: 600 })),
    /命令执行超时/,
  );
  assert.equal(box.kill.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 0);
});

test('读取二进制和过大文件时不把文件内容带回模型', async (t) => {
  const { run, files } = fixture(t);
  await run(async (call) => {
    for (const data of [Buffer.from([1, 0, 2]), Buffer.alloc(1024 * 1024 + 1, 65)]) {
      files.set('/home/user/data', data);
      await assert.rejects(call('read', { path: '~/data' }), /大文件或二进制/);
    }
  });
});

test('只交付指定文件，拒绝路径、链接、空文件、超限和重复交付', async (t) => {
  const { sandbox, box, files, run, create } = fixture(t);
  const name = '运费.xlsx';
  const data = Buffer.from([0, 255, 1, 2]);
  files.set('/home/user/' + name, data);
  const info = { type: 'file', size: data.length };
  box.files.getInfo = async () => info;
  sandbox.publish = t.mock.fn(async () => {});
  await run(async (call) => {
    const send = (name) => call('publish_file', { name });
    for (const invalid of [
      '../a.csv',
      'dir/a.txt',
      'a\\b.csv',
      '.env.csv',
      'a\n.csv',
      'a.html',
      'a'.repeat(256) + '.txt',
    ]) {
      await assert.rejects(send(invalid), /文件名/);
    }
    assert.equal(create.mock.callCount(), 0);
    const result = await send(name);
    assert.deepEqual(sandbox.publish.mock.calls[0].arguments, [name, data]);
    assert.deepEqual(result.details, { name, size: data.length });
    await assert.rejects(send(name), /重复/);
    info.size = 50 * 1024 * 1024;
    await assert.rejects(send('2.csv'), /超过/);
    info.size = 0;
    await assert.rejects(send('2.csv'), /非空/);
    info.size = 1;
    info.symlinkTarget = '/tmp/other';
    await assert.rejects(send('2.csv'), /普通文件/);
    assert.equal(sandbox.publish.mock.callCount(), 1);
    delete info.symlinkTarget;
    for (let i = 2; i <= 8; i++) {
      files.set('/home/user/' + i + '.csv', 'x');
      await send(i + '.csv');
    }
    await assert.rejects(send('9.csv'), /数量/);
  });
});

test('文件读取时变化或上传失败时不泄露 SDK 信息，允许同名重试', async (t) => {
  const { sandbox, box, files, run } = fixture(t);
  const name = '报表.csv';
  const path = '/home/user/' + name;
  box.files.getInfo = async () => ({ type: 'file', size: 3 });
  sandbox.publish = t.mock.fn(async () => {
    throw new Error('private-oss-url');
  });
  await run(async (call) => {
    const send = () => call('publish_file', { name });
    for (const content of ['a', 'abcd']) {
      files.set(path, content);
      await assert.rejects(send(), /交付失败/);
    }
    assert.equal(sandbox.publish.mock.callCount(), 0);
    files.set(path, 'abc');
    await assert.rejects(send(), { message: /^文件交付失败[^a-z]+$/ });
    sandbox.publish.mock.mockImplementation(async () => {});
    await send();
    assert.equal(sandbox.publish.mock.callCount(), 2);
  });
});
