import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Sandbox, CommandExitError, TimeoutError } from 'e2b';
import { sandboxConfig } from '@yt-agent/config';
import { withPiSession, runPromptWithSession } from '../dist/index.js';

process.env.BASE_URL = 'http://127.0.0.1:1/v1';
process.env.MODAL = 'offline';
process.env.API_KEY = 'host-secret';

function fixture(t, skillsDir) {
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
  const config = sandboxConfig({ FC_SANDBOX_API_KEY: 'test-key', PI_SKILLS_DIR: skillsDir });
  const sandbox = { config };
  const controller = new AbortController();
  const run = (fn, attachments = []) =>
    withPiSession({ provider: 'qwen', attachments, sandbox, signal: controller.signal }, async (session) => {
      const call = (name, args) =>
        session.getToolDefinition(name).execute('test', args, controller.signal, undefined, { cwd: '/host' });
      return fn(call, session);
    });
  return { box, create, files, run, sandbox, controller };
}

test('普通聊天不创建实例，工具仅开放时间和四个远程操作', async (t) => {
  const { run, create } = fixture(t);
  await run(async (call, session) => {
    assert.deepEqual(session.getActiveToolNames().sort(), [
      'bash',
      'edit',
      'get_current_time',
      'read',
      'update_plan',
      'write',
    ]);
    assert.match(session.systemPrompt, /<available_skills>/);
    assert.doesNotMatch(session.systemPrompt, /freight-summary|openpyxl|autofit|python-pptx|PyMuPDF/);
    await call('get_current_time', {});
  });
  assert.equal(create.mock.callCount(), 0);
});

test('并行调用共享一个禁止出网的杭州沙箱，Pi 负责文件编辑和命令结果', async (t) => {
  const { run, create, box, files } = fixture(t);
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
});

test('创建失败不回落本地，不泄漏密钥，同轮不重复申请', async (t) => {
  const { run, create } = fixture(t);
  create.mock.mockImplementation(async () => {
    throw new Error('test-key');
  });
  await run(async (call) => {
    for (let i = 0; i < 2; i++) {
      await assert.rejects(call('bash', { command: 'pwd' }), { message: /^FC 云沙箱创建失败[^a-z]*$/ });
    }
  });
  assert.equal(create.mock.callCount(), 1);
});

test('在创建中停止时仍回收晚到的沙箱，禁止后续执行', async (t) => {
  const { run, create, controller, box } = fixture(t);
  create.mock.mockImplementation(async () => {
    controller.abort();
    return box;
  });
  await assert.rejects(
    run((call) => call('bash', { command: 'test' })),
    { name: 'AbortError' },
  );
  assert.equal(box.kill.mock.callCount(), 1);
});

test('超量输出终止实例，禁止续用或重复销毁', async (t) => {
  const { run, box } = fixture(t);
  await run(async (call) => {
    await assert.rejects(call('bash', { command: 'x'.repeat(65536) }), /输出超过限制/);
    assert.equal(box.kill.mock.callCount(), 1);
    await assert.rejects(call('read', { path: 'other' }), /已关闭/);
  });
  assert.equal(box.kill.mock.callCount(), 1);
});

async function scriptedModel(t, ...calls) {
  const messages = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    messages.push(JSON.parse(body));
    const next = calls[messages.length - 1];
    if (next instanceof Error) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.end(`data: ${JSON.stringify({ error: { message: next.message } })}\n\n`);
    }
    const delta = { role: 'assistant' };
    if (next) {
      delta.tool_calls = [
        {
          index: 0,
          id: 'run' + messages.length,
          type: 'function',
          function: { name: next.name, arguments: JSON.stringify(next.args) },
        },
      ];
    } else delta.content = '完成';
    const response = { choices: [{ index: 0, delta, finish_reason: next ? 'tool_calls' : 'stop' }] };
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
  return messages;
}

test('Pi 自动重试沿用同一步骤，不向前端转发供应商错误', async (t) => {
  const requests = await scriptedModel(t, new Error('server overloaded: private-error'));
  const progress = [];
  const result = await runPromptWithSession('测试重试', { provider: 'qwen', onTool: (event) => progress.push(event) });
  assert.equal(result.text, '完成');
  assert.equal(requests.length, 2);
  assert.deepEqual(
    progress,
    ['running', 'completed'].map((status) => ({
      tool_call_id: 'pi:retry:1',
      label: '重试模型请求（第 1 次）',
      status,
    })),
  );
});

test('真实 Pi 工具循环只执行远程命令，并通过现有进度回调返回状态', async (t) => {
  const { sandbox, box } = fixture(t);
  const messages = await scriptedModel(t, { name: 'bash', args: { command: 'pwd' } });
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
      ['启动云沙箱', 'running'],
      ['启动云沙箱', 'completed'],
      ['执行代码', 'completed'],
    ],
  );
  assert.doesNotMatch(JSON.stringify([result.snapshot, messages]), /test-key|host-secret/);
  assert.equal(box.kill.mock.callCount(), 1);
});

test('未配密钥只提供时间和计划工具，不启用办公技能或本机工具', async () => {
  await withPiSession({ provider: 'qwen' }, async (session) => {
    assert.deepEqual(session.getActiveToolNames(), ['get_current_time', 'update_plan']);
    assert.doesNotMatch(session.systemPrompt, /<available_skills>|SKILL\.md|publish_file/);
  });
});

test('命令超时后关闭本轮沙箱，清理失败不覆盖原始错误', async (t) => {
  const { box, run } = fixture(t);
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

test('同名文件按序号导入一次，普通对话不读取 OSS 对象', async (t) => {
  const { run, files, create } = fixture(t);
  const load = t.mock.fn(async () => Buffer.from('first'));
  const inputs = [
    { name: '运费 (1).XLSX', mime_type: 'application/xlsx', data: load },
    { name: '运费 (1).XLSX', mime_type: 'application/xlsx', data: Buffer.from('second') },
  ];
  await run((call) => call('get_current_time', {}), inputs);
  assert.equal(load.mock.callCount(), 0);
  await run((call) => Promise.all([call('bash', { command: 'a' }), call('bash', { command: 'b' })]), inputs);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(load.mock.callCount(), 1);
  assert.equal(Buffer.from(files.get('/home/user/inputs/1.xlsx')).toString(), 'first');
  assert.equal(Buffer.from(files.get('/home/user/inputs/2.xlsx')).toString(), 'second');
});

test('分块传输按原始顺序合并，命令不包含用户文件名', async (t) => {
  const { run, box, files } = fixture(t);
  const data = Buffer.alloc(8 * 1024 * 1024 + 1, 7);
  const path = '/home/user/inputs/1.csv';
  box.commands.run = t.mock.fn(async (command) => {
    assert.equal(command, `cat ${path}.part0 ${path}.part1 > ${path} && rm ${path}.part0 ${path}.part1`);
    assert.deepEqual(Buffer.concat([0, 1].map((i) => Buffer.from(files.get(path + '.part' + i)))), data);
  });
  await run(
    (call) => call('write', { path: 'done', content: 'ok' }),
    [{ name: '成本 $(echo title).csv', mime_type: 'text/csv', data }],
  );
  assert.equal(box.commands.run.mock.callCount(), 1);
});

test('导入失败不泄露 OSS 信息、重试或执行命令，仍销毁实例', async (t) => {
  const { box, run } = fixture(t);
  const data = t.mock.fn(async () => {
    throw new Error('signed-url-secret');
  });
  box.commands.run = t.mock.fn();
  await run(
    async (call) => {
      for (let i = 0; i < 2; i++)
        await assert.rejects(call('bash', { command: 'pwd' }), { message: '无法将本轮附件导入沙箱，请重新发送' });
    },
    [{ name: 'a.pdf', mime_type: 'application/pdf', data }],
  );
  assert.equal(data.mock.callCount(), 1);
  assert.equal(box.commands.run.mock.callCount(), 0);
  assert.equal(box.kill.mock.callCount(), 1);
});

test('导入中止后不继续写入', async (t) => {
  const { box, run, files, controller } = fixture(t);
  const data = async () => {
    controller.abort();
    return Buffer.from('x');
  };
  await assert.rejects(
    run((call) => call('bash', { command: 'pwd' }), [{ name: 'a.csv', mime_type: 'text/csv', data }]),
    { name: 'AbortError' },
  );
  assert.equal(files.size, 0);
  assert.equal(box.kill.mock.callCount(), 1);
});

test('预装模板仅传入本轮文件，首次调用即可运行 Python', async (t) => {
  const { sandbox, create, run, files } = fixture(t);
  sandbox.config.template = 'yt-agent-office-v2';
  await run(
    async (call, session) => {
      assert.ok(!session.getActiveToolNames().includes('prepare_office'));
      await call('bash', { command: 'python3 -V' });
    },
    [{ name: '数据.pdf', mime_type: 'application/pdf', data: Buffer.from('%PDF-1.4') }],
  );
  assert.equal(create.mock.calls[0].arguments[0], sandbox.config.template);
  assert.deepEqual([...files.keys()], ['/home/user/inputs/1.pdf']);
});

test('离线包按需加载，每轮一次，已有 PDF 输入时自动加载', async (t) => {
  const { sandbox, box, run, files } = fixture(t);
  sandbox.config.office_bundle = import.meta.filename;
  const archive = '/tmp/yt-office.tar.gz';
  box.commands.run = t.mock.fn(async (cmd) => {
    assert.match(cmd, /^tar -xzf /);
  });
  await run(async (call) => {
    await call('write', { path: 'cost.csv', content: '1' });
    assert.equal(files.has(archive), false);
    await call('prepare_office', {});
    await call('prepare_office', {});
    assert.ok(files.has(archive));
  });
  assert.equal(box.commands.run.mock.callCount(), 1);
  await run(
    async (call, session) => {
      assert.ok(!session.getActiveToolNames().includes('prepare_office'));
      await call('write', { path: 'test.txt', content: 'ok' });
    },
    [{ name: '数据.pdf', mime_type: 'application/pdf', data: Buffer.from('%PDF-1.4') }],
  );
  assert.equal(box.commands.run.mock.callCount(), 2);
});

test('读取附件时取消，不再读取后续文件或请求模型', async (t) => {
  const messages = await scriptedModel(t);
  const second = t.mock.fn(async () => Buffer.from('第二份'));
  for (const count of [1, 2]) {
    const controller = new AbortController();
    const first = async () => {
      controller.abort();
      return Buffer.from('第一份');
    };
    const attachments = [
      { name: 'a.txt', mime_type: 'text/plain', data: first },
      { name: 'b.txt', mime_type: 'text/plain', data: second },
    ].slice(0, count);
    await assert.rejects(
      runPromptWithSession('总结附件', { provider: 'qwen', signal: controller.signal, attachments }),
      { name: 'AbortError' },
    );
  }
  assert.equal(second.mock.callCount(), 0);
  assert.equal(messages.length, 0);
});

test('沙箱未启用时二进制文件不发送给模型', async () => {
  await assert.rejects(
    runPromptWithSession('识别', {
      provider: 'qwen',
      attachments: [{ name: 'a.pdf', mime_type: 'application/pdf', data: Buffer.from('%PDF-1.5') }],
    }),
    /需要启用云沙箱/,
  );
});

test('预览校验交付字节，外部链接不阻止下载，非网页协议和含凭据的链接不渲染', async (t) => {
  const { box, sandbox } = fixture(t);
  const data = Buffer.from('test');
  const receipt = { digest: 'mismatch', rows: [[['网址', null]], [['公告', 'https://unknown.test']]] };
  box.commands.run = async () => ({ stdout: JSON.stringify(receipt) });
  box.files.getInfo = async () => ({ size: data.length, type: 'file' });
  box.files.read = async () => new Blob([data]).stream();
  sandbox.publish = t.mock.fn(async () => {});
  await withPiSession({ provider: 'qwen', sandbox }, async (session, turn) => {
    turn.searched = true;
    const send = () => session.getToolDefinition('publish_file').execute('test', { name: '结果.xlsx' });
    await assert.rejects(send, /核对成品表格/);
    receipt.digest = createHash('sha256').update(data).digest('hex');
    assert.equal(sandbox.publish.mock.callCount(), 0);
    receipt.rows.push(
      [['脚本', 'javascript:alert(1)']],
      [['带凭据', 'https://name:secret@example.org']],
      [['https://name:secret@example.org', null]],
    );
    await send();
    assert.equal(sandbox.publish.mock.callCount(), 1);
    assert.ok(turn.reports[0].includes('[公告](https://unknown.test/)'));
    assert.doesNotMatch(turn.reports[0], /javascript:|secret|来源核对|未核实/);
  });
});

test('历史文件按编号延迟读取，同名文件互不覆盖，重复导入保留副本', async (t) => {
  const { run, files, sandbox, create } = fixture(t);
  const load = t.mock.fn(async () => Buffer.from('AAA'));
  sandbox.history = [
    { name: '相同.csv', size: 3, role: 'assistant', load },
    { name: '相同.csv', size: 3, role: 'user', load: async () => Buffer.from('BBB') },
  ];
  await run(async (call) => {
    await assert.rejects(call('import_history_file', { file_number: 3 }), /不在当前会话/);
    assert.equal(create.mock.callCount(), 0);
    await call('import_history_file', { file_number: 1 });
    await call('import_history_file', { file_number: 2 });
    await call('import_history_file', { file_number: 1 });
    assert.equal(load.mock.callCount(), 1);
    assert.equal(Buffer.from(files.get('/home/user/history/1.csv')).toString(), 'AAA');
    assert.equal(Buffer.from(files.get('/home/user/history/2.csv')).toString(), 'BBB');
  });
});

test('读取暂时失败后自动恢复，不重跑命令，不重复交付，权限错误不重试', async (t) => {
  const { run, box, sandbox, create } = fixture(t);
  sandbox.publish = t.mock.fn(async () => {});
  const info = t.mock.method(box.files, 'exists', async () => {
    throw Object.assign(new Error('denied'), { status: 403 });
  });
  box.files.getInfo = async () => ({ type: 'file', size: 3 });
  let first = true;
  box.files.read = t.mock.fn(async () => {
    if (first) {
      first = false;
      throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    }
    return new Blob(['abc']).stream();
  });
  const command = t.mock.method(box.commands, 'run');
  await run(async (call) => {
    await call('bash', { command: 'echo ok' });
    await call('publish_file', { name: '测试.txt' });
    await assert.rejects(call('read', { path: 'private.txt' }));
  });
  assert.equal(info.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(box.files.read.mock.callCount(), 2);
  assert.equal(command.mock.callCount(), 1);
  assert.equal(sandbox.publish.mock.callCount(), 1);
});

test('退避期间取消不会继续访问文件', async (t) => {
  const { retryTransfer } = await import('../dist/index.js');
  const controller = new AbortController();
  const operation = t.mock.fn(async () => {
    throw Object.assign(new Error('timeout'), { status: 503 });
  });
  const pending = retryTransfer(operation, controller.signal);
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(operation.mock.callCount(), 1);
});

test('扩展目录为空或不存在时，内置技能和沙箱工具仍可使用', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'yt-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of [root, join(root, 'missing')]) {
    await t.test(dir === root ? '空目录' : '目录不存在', async (t) => {
      const { run, files } = fixture(t, dir);
      await run(async (call, session) => {
        assert.ok(session.systemPrompt.includes('/skills/excel/SKILL.md'));
        assert.doesNotMatch(session.systemPrompt, /freight-summary/);
        assert.equal((await call('bash', { command: 'pwd' })).content[0].text, 'pwd');
        assert.equal(files.size, 0);
      });
    });
  }
});

const skillsDir = fileURLToPath(new URL('./fixtures/skills/', import.meta.url));
const skill = '/home/user/skills/freight-summary';
const manifest = skill + '/SKILL.md';
const script = skill + '/scripts/summary.py';

test('Pi 只展示技能索引，分段读取说明、参考资料和拒绝越权都不创建实例', async (t) => {
  const { run, create } = fixture(t, skillsDir);
  await run(async (call, session) => {
    assert.ok(session.systemPrompt.includes(manifest));
    assert.doesNotMatch(session.systemPrompt, /scripts\/summary.py|pi-adapter\/skills/);
    const read = (path) => call('read', { path });
    assert.match((await read(manifest)).content[0].text, /scripts\/summary.py/);
    const part = await call('read', { path: 'skills/freight-summary/references/metrics.md', limit: 1 });
    assert.match(part.content[0].text, /^# 数据口径/);
    assert.doesNotMatch(part.content[0].text, /UTF-8/);
    await assert.rejects(read(skill + '/.env'), /技能文件不可用/);
    await assert.rejects(read(skill + '/../other/SKILL.md'), /技能文件不可用/);
    await assert.rejects(call('write', { path: manifest, content: 'replacement' }), /只读/);
  });
  assert.equal(create.mock.callCount(), 0);
});

test('技能仅在本轮首次执行时同步脚本与模板，并行命令共用一份资源', async (t) => {
  const { run, box, files, create } = fixture(t, skillsDir);
  const writes = t.mock.method(box.files, 'write');
  await run(async (call) => {
    await call('bash', { command: 'pwd' });
    assert.equal(files.size, 0);
    await call('read', { path: manifest });
    assert.equal(files.size, 0);
    await Promise.all([1, 2].map(() => call('bash', { command: 'pwd' })));
    assert.equal(writes.mock.callCount(), 2);
    assert.deepEqual([...files.keys()].sort(), [skill + '/assets/columns.json', script]);
    assert.match(Buffer.from(files.get(script)).toString(), /csv.DictReader/);
  });
  files.clear();
  await run((call) => call('bash', { command: 'pwd' }));
  assert.equal(files.size, 0);
  assert.equal(create.mock.callCount(), 2);
  assert.equal(box.kill.mock.callCount(), 2);
});

test('多技能只同步已激活技能的脚本和模板，忽略链接和参考资料内的同名目录', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'yt-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['reports', 'reports-pro', 'word']) {
    const dir = join(root, name);
    await mkdir(join(dir, 'scripts'), { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: test\n---\n示例`);
    await writeFile(join(dir, 'scripts', 'run.py'), name);
  }
  const dir = join(root, 'reports');
  await mkdir(join(dir, 'references', 'scripts'), { recursive: true });
  await writeFile(join(dir, 'references', 'scripts', 'example.py'), '仅供阅读');
  await symlink(join(dir, 'SKILL.md'), join(dir, 'scripts', 'linked.py'));

  const { run, files } = fixture(t, root);
  const base = '/home/user/skills/reports';
  await run(async (call) => {
    const word = await call('read', { path: 'skills/word/SKILL.md' });
    assert.match(word.content[0].text, /python-docx/);
    await assert.rejects(call('read', { path: 'skills/word/scripts/run.py' }), /技能文件不可用/);
    await call('read', { path: base + '/SKILL.md' });
    await assert.rejects(call('read', { path: base + '/scripts/linked.py' }), /技能文件不可用/);
    await call('bash', { command: 'pwd' });
    assert.deepEqual([...files.keys()], [base + '/scripts/run.py']);
  });
});

test('技能资源上传失败时不执行命令，不返回底层凭据，允许下次调用重试', async (t) => {
  const { run, box } = fixture(t, skillsDir);
  const execute = t.mock.method(box.commands, 'run');
  const upload = t.mock.method(box.files, 'write');
  upload.mock.mockImplementationOnce(async () => {
    throw new Error('host-secret');
  });
  await run(async (call) => {
    await call('read', { path: manifest });
    await assert.rejects(call('bash', { command: 'pwd' }), { message: '技能资源导入失败，本次命令未执行' });
    assert.equal(execute.mock.callCount(), 0);
    await call('bash', { command: 'pwd' });
    assert.equal(execute.mock.callCount(), 1);
  });
});

test('显式 /skill 命令经 Pi 输入扩展加载正文，保留用户指令与附件，直接调用 bash 也能使用脚本', async (t) => {
  const { sandbox, files, box } = fixture(t, skillsDir);
  const requests = await scriptedModel(t, { name: 'bash', args: { command: 'python3 ' + script + ' inputs/1.csv' } });
  const attachments = [{ name: '明细.csv', mime_type: 'text/csv', data: Buffer.from('省份,运费\n江苏,10') }];
  await runPromptWithSession('/skill:freight-summary\n请按省份分析', { provider: 'qwen', sandbox, attachments });
  const user = JSON.stringify(requests[0].messages.find((m) => m.role === 'user'));
  assert.match(user, /按省份汇总运费/);
  assert.match(user, /请按省份分析/);
  assert.match(user, /inputs\/1.csv/);
  assert.doesNotMatch(user, /pi-adapter|host-secret|test-key/);
  assert.ok(files.has(script));
  assert.equal(box.kill.mock.callCount(), 1);
});

test('普通提问通过 Pi 的 read 按需加载技能，读到正文前不启动沙箱', async (t) => {
  const { sandbox, create } = fixture(t, skillsDir);
  const requests = await scriptedModel(t, { name: 'read', args: { path: manifest } });
  await runPromptWithSession('按省份统计物流订单的运费', { provider: 'qwen', sandbox });
  const first = JSON.stringify(requests[0].messages);
  assert.ok(first.includes(manifest));
  assert.doesNotMatch(first, /scripts\/summary.py/);
  assert.match(requests[1].messages.at(-1).content, /scripts\/summary.py/);
  assert.equal(create.mock.callCount(), 0);
});

test('仅发技能命令与附件时，保留文件名并遵守模型的检索配置', async (t) => {
  const { sandbox, create } = fixture(t, skillsDir);
  const requests = await scriptedModel(t);
  const attachments = [{ name: '最新订单.csv', mime_type: 'text/csv', data: Buffer.from('省份,运费\n江苏,10') }];
  await runPromptWithSession('/skill:freight-summary', { provider: 'qwen', sandbox, attachments });
  const messages = JSON.stringify(requests[0].messages);
  assert.match(messages, /最新订单.csv/);
  assert.doesNotMatch(messages, /公开网页检索/);
  assert.equal(create.mock.callCount(), 0);
});

test('测试技能仅在指定目录的会话生效，不会泄漏到默认会话', async (t) => {
  const { run, create } = fixture(t, skillsDir);
  await run(async (_, session) => assert.ok(session.systemPrompt.includes(manifest)));
  const config = sandboxConfig({ FC_SANDBOX_API_KEY: 'test-key' });
  const requests = await scriptedModel(t);
  await runPromptWithSession('你好', { provider: 'qwen', sandbox: { config } });
  const messages = JSON.stringify(requests[0].messages);
  assert.match(messages, /<available_skills>/);
  assert.doesNotMatch(messages, /freight-summary|publish_file|prepare_office|yt-pi-prompt-/);
  assert.match(messages, /当前无法交付下载文件/);
  assert.equal(create.mock.callCount(), 0);
});
