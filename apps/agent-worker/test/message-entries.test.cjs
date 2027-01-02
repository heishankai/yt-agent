const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { DataSource } = require('typeorm');
const { AgentSession, AgentMessage, postgresOptions } = require('@yt-agent/database');
const { SessionRunService } = require('../dist/session-run.service.js');
const { AgentRunProcessor } = require('../dist/agent-run.processor.js');

async function setup(t, replyForRequest = () => '相同回复', enableSandbox = false) {
  const modelRequests = [];
  const tools = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const input = JSON.parse(Buffer.concat(body).toString());
    modelRequests.push(input.messages);
    tools.push(input.tools);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const reply = replyForRequest(modelRequests.length - 1);
    const { content, usage, tool_calls } = typeof reply === 'string' ? { content: reply } : reply;
    const chunk = {
      usage,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content, tool_calls },
          finish_reason: tool_calls ? 'tool_calls' : 'stop',
        },
      ],
    };
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  // Node 的测试运行器为本文件使用单独的进程。
  process.env.BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.API_KEY = 'local-test';
  process.env.MODAL = 'local-test';
  process.env.FC_SANDBOX_API_KEY = enableSandbox ? 'local' : '';

  const db = await new DataSource(postgresOptions()).initialize();
  const runner = db.createQueryRunner();
  t.after(async () => {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
      await db.destroy();
    }
  });
  await runner.startTransaction();
  const sessions = runner.manager.getRepository(AgentSession);
  const messages = runner.manager.getRepository(AgentMessage);
  const storage = {};
  const processor = new AgentRunProcessor(new SessionRunService(runner.manager, storage));
  return { runner, sessions, messages, processor, modelRequests, storage, tools };
}

test('从旧节点续聊时只关联当前路径的新增消息，快照保留其他路径', async (t) => {
  const { runPromptWithSession } = await import('@yt-agent/pi-adapter');
  const { modelRequests } = await setup(t);
  const ask = (prompt, previous) => runPromptWithSession(prompt, { provider: 'qwen', previous });
  const first = await ask('第一轮');
  const other = await ask('旁支提问', first.snapshot);
  const current = await ask('当前提问', { ...other.snapshot, leaf_entry_id: first.snapshot.leaf_entry_id });
  const { entries } = current.snapshot;
  assert.ok(entries.some((entry) => entry.id === other.assistant_entry_id));
  const added = entries.slice(other.snapshot.entries.length);
  assert.equal(added[0].parentId, first.snapshot.leaf_entry_id);
  assert.equal(added.find((entry) => entry.message?.role === 'user').id, current.user_entry_id);
  assert.equal(added.find((entry) => entry.message?.role === 'assistant').id, current.assistant_entry_id);
  const context = JSON.stringify(modelRequests.at(-1));
  assert.match(context, /第一轮/);
  assert.match(context, /当前提问/);
  assert.doesNotMatch(context, /旁支提问/);
});

test('同一会话从千问切到 Pi 内置 OpenAI 再切回，两边均收到已有上下文', async (t) => {
  const { sessions, messages, processor, modelRequests } = await setup(t, () => '千问首轮答复');
  const session = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    const message = {
      type: 'message',
      id: 'msg_test',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'OpenAI第二轮答复', annotations: [] }],
    };
    const response = { id: 'resp_test', status: 'completed', output: [message] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const events = [
      { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
      { type: 'response.output_text.delta', output_index: 0, delta: message.content[0].text },
      { type: 'response.output_item.done', output_index: 0, item: message },
      { type: 'response.completed', response },
    ];
    res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.OPENAI_API_KEY = 'openai-local-test';
  delete process.env.OPENAI_MODAL;
  for (const [provider, prompt] of [
    ['qwen', '第一问'],
    ['openai', '第二问'],
    ['qwen', '第三问'],
  ]) {
    const user = await messages.save({ session_id: session.id, role: 'user', content: prompt });
    await processor.process({
      name: 'prompt',
      data: {
        session_id: session.id,
        user_message_id: user.id,
        reply_message_id: randomUUID(),
        prompt,
        provider,
      },
    });
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/v1/responses');
  assert.equal(requests[0].auth, 'Bearer openai-local-test');
  assert.equal(requests[0].body.model, 'gpt-6.3-astra');
  assert.ok(JSON.stringify(requests[0].body.input).includes('千问首轮答复'));
  assert.equal(modelRequests.length, 2);
  assert.ok(JSON.stringify(modelRequests[1]).includes('OpenAI第二轮答复'));
});

test('长聊天触发 Pi 自动压缩，下一轮恢复摘要和近期消息，数据库保留原始对话', async (t) => {
  const summary = '配送摘要：已约定周五到货。';
  const replies = [
    '已记录约定',
    { content: '已核对清单', usage: { prompt_tokens: 125000, completion_tokens: 4, total_tokens: 125004 } },
    { content: summary, usage: { prompt_tokens: 800, completion_tokens: 12, total_tokens: 812 } },
    '周五到货',
  ];
  const { sessions, messages, processor, modelRequests, runner } = await setup(t, (index) => replies[index]);
  const session = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  const events = [];
  processor.replies = { open: () => ({ write: (update) => events.push(update), close() {} }) };
  const early = '原始约定编号 FOX-173：周五到货';
  const recent = '近期清单 ' + 'item '.repeat(20000);
  const followup = '约定哪天到货？';
  for (const [prompt, expected] of [
    [early, '已记录约定'],
    [recent, '已核对清单'],
    [followup, '周五到货'],
  ]) {
    const user = await messages.save({ session_id: session.id, role: 'user', content: prompt });
    const reply = await processor.process({
      name: 'prompt',
      attemptsStarted: 1,
      data: {
        session_id: session.id,
        user_message_id: user.id,
        reply_message_id: randomUUID(),
        prompt,
      },
    });
    assert.equal(reply, expected);
  }
  assert.deepEqual(
    events.filter((event) => typeof event !== 'string'),
    [{ compaction: 'running' }, { compaction: 'completed' }],
  );
  assert.ok(!JSON.stringify(events).includes(summary));
  const history = await messages.findBy({ session_id: session.id, role: 'assistant' });
  const marked = history.filter((row) => row.execution);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].execution.compaction, 'completed');
  assert.deepEqual(marked[0].execution.tools, []);
  assert.ok(!JSON.stringify(history).includes(summary));
  const compacted = await runner.query(
    `
    SELECT payload->>'summary' AS summary FROM agent.session_entries
    WHERE session_id = $1 AND payload->>'type' = 'compaction'
  `,
    [session.id],
  );
  assert.deepEqual(compacted, [{ summary }]);
  const usageRows = await runner.query(
    'SELECT total_tokens FROM agent.token_usage WHERE session_id = $1 ORDER BY total_tokens',
    [session.id],
  );
  assert.deepEqual(
    usageRows.map((row) => row.total_tokens),
    [0, 0, 125004 + 812],
  );
  assert.equal(modelRequests.length, 4);
  const restored = JSON.stringify(modelRequests.at(-1));
  assert.ok(restored.includes(summary) && restored.includes('近期清单') && restored.includes(followup));
  assert.ok(!restored.includes('FOX-173'));
  assert.equal(await messages.countBy({ session_id: session.id }), 6);
  assert.equal(await messages.countBy({ session_id: session.id, role: 'user', content: early }), 1);
});

test('保存已提交却丢失确认时，按原回复 ID 确认结果，不重复生成或计数', async (t) => {
  const { sessions, messages, processor, runner, modelRequests } = await setup(t, () => ({
    content: '已保存',
    usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
  }));
  const { id: session_id } = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  const user = await messages.save({ session_id, role: 'user', content: '测试' });
  const reply_message_id = randomUUID();
  const transaction = runner.manager.transaction.bind(runner.manager);
  const transactions = t.mock.method(runner.manager, 'transaction');
  transactions.mock.mockImplementationOnce(async (work) => {
    await transaction(work);
    throw Object.assign(new Error('模拟提交确认丢失'), { code: 'ECONNRESET' });
  }, 1);
  const data = { session_id, user_message_id: user.id, reply_message_id, prompt: user.content };
  assert.equal(await processor.process({ name: 'prompt', data }), '已保存');
  assert.equal(transactions.mock.callCount(), 3);
  assert.equal(modelRequests.length, 1);
  assert.equal(await messages.countBy({ session_id }), 2);
  const rows = await runner.query('SELECT total_tokens FROM agent.token_usage WHERE session_id = $1', [session_id]);
  assert.deepEqual(rows, [{ total_tokens: 25 }]);
});

test('空回复失败后用原任务恢复，只保存一次问题和回复', async (t) => {
  const { sessions, messages, processor, modelRequests } = await setup(t, (i) => (i === 0 ? '' : '收到'));
  const session = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  const user = await messages.save({ session_id: session.id, role: 'user', content: '再试一次' });
  const reply_message_id = randomUUID();
  const events = [];
  t.mock.method(processor.logger, 'log', (line) => events.push(JSON.parse(line).event));
  const job = {
    id: '43',
    timestamp: Date.now(),
    name: 'prompt',
    data: {
      session_id: session.id,
      user_message_id: user.id,
      reply_message_id,
      prompt: user.content,
    },
  };
  await assert.rejects(processor.process(job));
  assert.equal(await messages.countBy({ session_id: session.id }), 1);
  assert.equal(await processor.process(job), '收到');
  assert.equal(await processor.process(job), '收到');
  assert.deepEqual(events, ['prompt.started', 'prompt.started', 'prompt.reply_saved', 'prompt.reply_reused']);
  const rows = await messages.findBy({ session_id: session.id });
  assert.deepEqual(rows.map((row) => row.id).sort(), [user.id, reply_message_id].sort());
  assert.equal(modelRequests.length, 2);
});

test('重复提问和重试准确关联节点，按轮记录用量，缓存与推理不重复累计', async (t) => {
  const { runner, sessions, messages, processor, modelRequests } = await setup(t, () => ({
    content: '相同回复',
    usage: {
      prompt_tokens: 100,
      prompt_tokens_details: { cached_tokens: 25, cache_write_tokens: 5 },
      completion_tokens: 30,
      completion_tokens_details: { reasoning_tokens: 10 },
      total_tokens: 130,
    },
  }));
  const session = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  const messageIds = [];
  let lastJob;
  for (let i = 0; i < 2; i++) {
    const user = await messages.save({ session_id: session.id, role: 'user', content: '重复提问' });
    const replyId = randomUUID();
    lastJob = {
      name: 'prompt',
      data: {
        session_id: session.id,
        user_message_id: user.id,
        reply_message_id: replyId,
        prompt: user.content,
      },
    };
    assert.equal(await processor.process(lastJob), '相同回复');
    messageIds.push(user.id, replyId);
  }
  assert.equal(await processor.process(lastJob), '相同回复');
  assert.equal(modelRequests.length, 2);
  const usage = await runner.query('SELECT * FROM agent.token_usage WHERE session_id = $1', [session.id]);
  assert.deepEqual(usage.map((row) => row.reply_message_id).sort(), [messageIds[1], messageIds[3]].sort());
  for (const row of usage) {
    assert.equal(row.provider, 'qwen');
    assert.equal(row.model_id, 'local-test');
    assert.equal(row.context_window, 128000);
    assert.equal(row.auto_compaction, true);
    assert.equal(row.input_tokens, 70);
    assert.equal(row.output_tokens, 30);
    assert.equal(row.cache_read_tokens, 25);
    assert.equal(row.cache_write_tokens, 5);
    assert.equal(row.total_tokens, 130);
  }
  const links = await runner.query(
    `
    SELECT m.id, m.role, e.entry_id, e.payload->'message'->>'role' AS pi_role
    FROM agent.messages m JOIN agent.session_entries e
      ON (m.session_id, m.pi_entry_id) = (e.session_id, e.entry_id)
    WHERE m.session_id = $1 ORDER BY e.entry_seq
  `,
    [session.id],
  );
  assert.deepEqual(
    links.map((row) => row.id),
    messageIds,
  );
  assert.equal(new Set(links.map((row) => row.entry_id)).size, 4);
  for (const row of links) assert.equal(row.role, row.pi_role);

  const [saved] = await runner.query('SELECT leaf_entry_id FROM agent.sessions WHERE id = $1', [session.id]);
  assert.equal(saved.leaf_entry_id, links.at(-1).entry_id);
});

test('同一用户交替追问两个聊天时，模型请求只携带各自的完整对话', async (t) => {
  const replies = ['已记下青竹', '已记下松果', '青竹', '松果'];
  const { sessions, messages, processor, modelRequests } = await setup(t, (index) => replies[index]);
  const owner = { tenant_id: 'test', principal_id: 'test' };
  const a = await sessions.save({ ...owner });
  const b = await sessions.save({ ...owner });
  const firstA = '记住本聊天的代号青竹';
  const firstB = '记住本聊天的代号松果';
  const question = '我刚才给你的代号是什么？';

  for (const [chat, prompt] of [
    [a, firstA],
    [b, firstB],
    [a, question],
    [b, question],
  ]) {
    const user = await messages.save({ session_id: chat.id, role: 'user', content: prompt });
    await processor.process({
      name: 'prompt',
      data: {
        session_id: chat.id,
        prompt,
        user_message_id: user.id,
        reply_message_id: randomUUID(),
      },
    });
  }

  const conversations = modelRequests.map((request) =>
    request
      .filter((message) => message.role !== 'system' && message.role !== 'developer')
      .map(({ role, content }) => [
        role,
        typeof content === 'string' ? content : content.map((part) => part.text).join(''),
      ]),
  );
  assert.deepEqual(conversations, [
    [['user', firstA]],
    [['user', firstB]],
    [
      ['user', firstA],
      ['assistant', replies[0]],
      ['user', question],
    ],
    [
      ['user', firstB],
      ['assistant', replies[1]],
      ['user', question],
    ],
  ]);
});

test('Worker 从本轮消息取回图片和文本，Pi 在同一条用户输入中发送两者', async (t) => {
  const { runner, sessions, messages, processor, modelRequests, storage } = await setup(t);
  const { id: session_id } = await sessions.save({ tenant_id: randomUUID(), principal_id: randomUUID() });
  const prompt = '对照这张截图和表格';
  const user = await messages.save({ session_id, role: 'user', content: prompt });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const objects = new Map([
    ['test/image', Buffer.from(png, 'base64')],
    ['test/csv', Buffer.from('运费,123')],
  ]);
  storage.get = async (key) => objects.get(key);
  await runner.query(
    `INSERT INTO agent.message_attachments (session_id,message_id, position, name, mime_type, object_key,size)
     VALUES ($1,$2, 0, '截图.png', 'image/png', 'test/image',$3), ($1,$2, 1, '运费.csv', 'text/plain', 'test/csv',$4)`,
    [session_id, user.id, objects.get('test/image').length, objects.get('test/csv').length],
  );
  await processor.process({
    name: 'prompt',
    data: {
      session_id,
      user_message_id: user.id,
      reply_message_id: randomUUID(),
      prompt,
      provider: 'qwen',
      has_attachments: true,
    },
  });
  const [{ content }] = modelRequests[0].filter((message) => message.role === 'user');
  assert.ok(content.some((part) => part.text?.includes(prompt) && part.text.includes('运费,123')));
  assert.ok(content.some((part) => part.image_url?.url === 'data:image/png;base64,' + png));

  const [{ ref }] = await runner.query(
    `SELECT payload#>>'{message,content,1,data}' AS ref
    FROM agent.session_entries WHERE session_id=$1 AND payload#>>'{message,role}'='user'`,
    [session_id],
  );
  assert.equal(ref, 'attachment:0');
  const next = await messages.save({ session_id, role: 'user', content: '刚才的截图是什么？' });
  await processor.process({
    name: 'prompt',
    data: {
      session_id,
      user_message_id: next.id,
      reply_message_id: randomUUID(),
      prompt: next.content,
      provider: 'qwen',
    },
  });
  assert.ok(JSON.stringify(modelRequests[1]).includes(png));
});

test('旧附件回读不一致保留原件，成功才替换图片引用，重复迁移无副作用', async (t) => {
  const { migrateAttachments } = require('../dist/migrate-attachments.js');
  const { runner, sessions, messages } = await setup(t);
  const { id } = await sessions.save({ tenant_id: randomUUID(), principal_id: randomUUID() });
  const bytes = Buffer.from('source');
  const entry = {
    id: 'old',
    type: 'message',
    message: { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }] },
  };
  await runner.query('INSERT INTO agent.session_entries(session_id,payload) VALUES($1,$2)', [id, entry]);
  const msg = await messages.save({ session_id: id, role: 'user', content: '历史', pi_entry_id: 'old' });
  await runner.query(
    `INSERT INTO agent.message_attachments(session_id,message_id,position,name,mime_type,size,data)
     VALUES ($1,$2,0,'old.png','image/png',$3,$4)`,
    [id, msg.id, bytes.length, bytes],
  );
  const storage = { key: () => randomUUID(), put: async () => {}, get: async () => Buffer.from('bad') };
  const run = () => migrateAttachments(runner.manager, storage, id);
  const read = async () =>
    (
      await runner.query(
        `SELECT a.data,e.payload#>>'{message,content,0,data}' AS ref
    FROM agent.message_attachments a JOIN agent.session_entries e ON a.session_id=e.session_id WHERE a.message_id=$1`,
        [msg.id],
      )
    )[0];
  await assert.rejects(run(), /校验失败/);
  assert.deepEqual(await read(), { data: bytes, ref: bytes.toString('base64') });
  storage.get = async () => bytes;
  assert.equal(await run(), 1);
  assert.deepEqual(await read(), { data: null, ref: 'attachment:0' });
  assert.equal(await run(), 0);
});

test('删除聊天、过期草稿都进入清理队列，失败可重试，延迟复查后移除任务', async (t) => {
  const { AttachmentCleanup } = require('../dist/attachment-cleanup.js');
  const { runner, sessions } = await setup(t);
  const { id } = await sessions.save({ tenant_id: randomUUID(), principal_id: randomUUID() });
  await runner.query(
    `INSERT INTO agent.message_attachments(session_id,name,mime_type,size,object_key,expires_at)
    VALUES ($1,'a.txt','text/plain',5,'test/expired',now()-interval '1 hour'),
    ($1,'b.txt','text/plain',5,'test/deleted',now()+interval '1 hour')`,
    [id],
  );
  const removed = [];
  const cleanup = new AttachmentCleanup(runner.manager, {
    remove: async (key) => {
      if (!key.startsWith('test/')) return;
      removed.push(key);
      if (removed.length === 1) throw Error('offline');
    },
  });
  const pending = () => runner.query("SELECT attempts FROM agent.oss_deletions WHERE object_key='test/expired'");
  await cleanup.process();
  assert.deepEqual(await pending(), [{ attempts: 1 }]);
  assert.deepEqual(removed, ['test/expired']);
  await sessions.delete(id);
  await runner.query("UPDATE agent.oss_deletions SET retry_at=now(),recheck_at=NULL WHERE object_key='test/expired'");
  await cleanup.process();
  assert.deepEqual(await pending(), []);
  assert.deepEqual(removed.slice(1).sort(), ['test/deleted', 'test/expired']);
  const [row] = await runner.query(
    "SELECT retry_at>now() AS deferred FROM agent.oss_deletions WHERE object_key='test/deleted'",
  );
  assert.equal(row.deferred, true);
  await runner.query("UPDATE agent.oss_deletions SET retry_at=now() WHERE object_key='test/deleted'");
  await cleanup.process();
  assert.equal(removed.at(-1), 'test/deleted');
});

test('Pi 交付的文件随回复提交，失败对象等待过期，重复任务不重传，删除会话清理全部对象', async (t) => {
  const { createRequire } = require('node:module');
  const { Sandbox } = createRequire(require.resolve('../../../packages/pi-adapter/package.json'))('e2b');
  const data = Buffer.from('private-file-content');
  const imported = new Map();
  t.mock.method(Sandbox, 'create', async () => ({
    files: {
      write: async (path, bytes) => imported.set(path, Buffer.from(bytes)),
      getInfo: async () => ({ type: 'file', size: data.length }),
      read: async () => new Blob([data]).stream(),
    },
    kill: async () => true,
  }));
  const names = ['省份.csv', '失败.xlsx', '运费.pdf'];
  const tool_calls = names.map((name, index) => ({
    index,
    id: 'file' + index,
    type: 'function',
    function: { name: 'publish_file', arguments: JSON.stringify({ name }) },
  }));
  const { runner, sessions, messages, processor, modelRequests, storage } = await setup(
    t,
    (i) => (i === 0 ? { tool_calls } : '处理完成'),
    true,
  );
  storage.key = (tenant, session, id) => [tenant, session, id].join('/');
  storage.put = t.mock.fn(async (_key, _data, _mime, name) => {
    if (name === names[1]) throw new Error('private-oss-error');
  });
  const { id: session_id } = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  const prompt = '生成报表';
  const user = await messages.save({ session_id, role: 'user', content: prompt });
  const inputKey = 'test/input/' + session_id;
  storage.get = t.mock.fn(async (key) => {
    assert.equal(key, inputKey);
    return data;
  });
  await runner.query(
    `INSERT INTO agent.message_attachments(session_id,message_id,position,name,mime_type,object_key,size)
     VALUES ($1,$2,0,'账单.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',$3,$4)`,
    [session_id, user.id, inputKey, data.length],
  );
  const reply_message_id = randomUUID();
  const job = {
    name: 'prompt',
    data: { session_id, has_attachments: true, user_message_id: user.id, reply_message_id, prompt, provider: 'qwen' },
  };
  await processor.process(job);
  await processor.process(job);
  assert.equal(modelRequests.length, 2);
  const { execution } = await messages.findOneByOrFail({ id: reply_message_id });
  assert.equal(execution.status, 'completed');
  assert.ok(
    execution.tools.every(
      (step) => step.started_at > 0 && step.duration_ms >= 0 && step.duration_ms <= execution.duration_ms,
    ),
  );
  assert.deepEqual(
    execution.tools.filter((step) => step.label === '生成下载文件').map((step) => step.status),
    ['completed', 'failed', 'completed'],
  );
  for (const label of ['启动云沙箱', '导入附件']) {
    assert.equal(execution.tools.filter((step) => step.label === label).length, 1);
  }
  assert.doesNotMatch(JSON.stringify(execution), /private-oss-error|账单|运费|test\/input/);
  assert.equal(storage.put.mock.callCount(), 3);
  assert.equal(storage.get.mock.callCount(), 1);
  assert.deepEqual(imported.get('/home/user/inputs/1.xlsx'), data);
  assert.match(JSON.stringify(modelRequests[0]), /账单.xlsx.*inputs\/1.xlsx/);
  const rows = await runner.query(
    `SELECT name,position,message_id,expires_at IS NOT NULL AS pending,data
    FROM agent.message_attachments WHERE session_id=$1 AND object_key<>$2 ORDER BY position`,
    [session_id, inputKey],
  );
  assert.deepEqual(
    rows,
    [names[0], names[2], names[1]].map((name, i) => ({
      name,
      position: i === 2 ? null : i,
      message_id: i === 2 ? null : reply_message_id,
      pending: i === 2,
      data: null,
    })),
  );
  const entries = await runner.query('SELECT payload FROM agent.session_entries WHERE session_id=$1', [session_id]);
  const snapshot = JSON.stringify([entries, modelRequests]);
  for (const value of [
    inputKey,
    'private-oss-error',
    data.toString(),
    data.toString('base64'),
    storage.put.mock.calls[0].arguments[0],
  ]) {
    assert.ok(!snapshot.includes(value));
  }
  await messages.delete({ session_id });
  await runner.query('DELETE FROM agent.session_entries WHERE session_id=$1', [session_id]);
  await sessions.delete(session_id);
  const cleanup = await runner.query('SELECT object_key FROM agent.oss_deletions WHERE object_key LIKE $1', [
    'test/' + session_id + '/%',
  ]);
  assert.equal(cleanup.length, 3);
});

test('仅复用本会话已绑定的原件与成品，换沙箱后按需导入，断线回读不重复上传', async (t) => {
  const { createRequire } = require('node:module');
  const { Sandbox } = createRequire(require.resolve('../../../packages/pi-adapter/package.json'))('e2b');
  const imports = [];
  const objects = new Map();
  const make = t.mock.method(Sandbox, 'create', async () => {
    const n = imports.length;
    const imported = new Map();
    imports.push(imported);
    const data = n === 0 ? 'original' : 'revised';
    return {
      files: {
        write: async (path, buffer) => imported.set(path, Buffer.from(buffer).toString()),
        getInfo: async () => ({ type: 'file', size: data.length }),
        read: async () => new Blob([data]).stream(),
      },
      kill: async () => true,
    };
  });
  const call = (id, name, args) => ({
    tool_calls: [{ id, index: 0, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
  const responses = [
    call('a', 'publish_file', { name: '订单.csv' }),
    '已生成',
    call('b', 'import_history_file', { file_number: 1 }),
    call('c', 'publish_file', { name: '订单修改.csv' }),
    '已修改',
    '普通回复',
    call('d', 'import_history_file', { file_number: 1 }),
    '无文件',
  ];
  const { runner, sessions, messages, processor, storage, modelRequests, tools } = await setup(
    t,
    (i) => responses[i],
    true,
  );
  storage.key = (tenant, session, id) => [tenant, session, id].join('/');
  storage.put = t.mock.fn(async (key, data) => {
    objects.set(key, data);
    if (objects.size === 1) throw Object.assign(new Error('connection lost'), { code: 'ECONNRESET' });
  });
  storage.get = t.mock.fn(async (key) => objects.get(key));
  const one = await sessions.save({ tenant_id: 'a', principal_id: 'first' });
  const other = await sessions.save({ tenant_id: 'a', principal_id: 'second' });
  const send = async (session_id, prompt, reference_id) => {
    const user = await messages.save({ session_id, role: 'user', content: prompt, reference_id });
    await processor.process({
      name: 'prompt',
      data: { session_id, user_message_id: user.id, reply_message_id: randomUUID(), provider: 'qwen', prompt },
    });
    return user;
  };
  await send(one.id, '生成订单.csv');
  // 另一个租户、同名原件、临时对象、非当前路径均不应被误选。
  const foreign = await sessions.save({ tenant_id: 'b', principal_id: 'first' });
  for (const sid of [foreign.id, other.id, one.id]) {
    const entry = {
      id: randomUUID(),
      parentId: null,
      type: 'message',
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: '旁支', timestamp: Date.now() },
    };
    await runner.query('INSERT INTO agent.session_entries(session_id,payload) VALUES($1,$2)', [sid, entry]);
    const user = await messages.save({ session_id: sid, role: 'user', content: '旁支', pi_entry_id: entry.id });
    await runner.query(
      "INSERT INTO agent.message_attachments(session_id,message_id,position,name,mime_type,object_key,size) VALUES ($1,$2,0,'订单.csv','text/csv',$3,7)",
      [sid, user.id, 'other/' + sid],
    );
  }
  await runner.query(
    "INSERT INTO agent.message_attachments(session_id,name,mime_type,object_key,size,expires_at) VALUES ($1,'订单.csv','text/csv',$2,7,now()+interval '1 hour')",
    [one.id, 'staged/' + one.id],
  );
  const [original] = await runner.query('SELECT id,message_id FROM agent.message_attachments WHERE object_key=$1', [
    [...objects.keys()][0],
  ]);
  await runner.query(
    "INSERT INTO agent.message_attachments(session_id,message_id,position,name,mime_type,object_key,size) VALUES ($1,$2,1,'订单.csv','text/csv',$3,7)",
    [one.id, original.message_id, 'duplicate/' + one.id],
  );
  await send(one.id, '把刚才的文件增加一列', original.id);
  const tool = tools[2].find((item) => item.function.name === 'import_history_file');
  assert.doesNotMatch(tool.function.description, /用户明确选定|订单.csv/);
  const context = JSON.stringify(modelRequests[2].at(-1));
  assert.match(context, /用户明确选定的历史附件/);
  assert.equal(context.match(/订单\.csv/g)?.length, 1);
  await send(other.id, '你好');
  await send(other.id, '读取刚才的文件');
  assert.doesNotMatch(JSON.stringify(modelRequests.slice(5)), /订单\.csv/);
  assert.equal(make.mock.callCount(), 2);
  assert.equal(imports[1].get('/home/user/history/1.csv'), 'original');
  assert.equal(storage.put.mock.callCount(), 2);
  assert.equal(objects.size, 2);
  assert.deepEqual(
    [...objects.values()].map((x) => x.toString()),
    ['original', 'revised'],
  );
  assert.equal(storage.get.mock.callCount(), 2);
  assert.ok(storage.get.mock.calls.every((c) => c.arguments[0].startsWith('a/' + one.id + '/')));
  assert.ok(!JSON.stringify(modelRequests).includes('a/' + one.id + '/'));
});

test('执行工具后无正文，失败记录挂在提问上，重新执行成功后移除', async (t) => {
  const tool_calls = [
    { index: 0, id: 'clock', type: 'function', function: { name: 'get_current_time', arguments: '{}' } },
  ];
  const { sessions, messages, processor } = await setup(t, (i) => [{ tool_calls }, '', '收到'][i]);
  const { id: session_id } = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  const user = await messages.save({ session_id, role: 'user', content: '几点了' });
  const job = {
    name: 'prompt',
    data: {
      session_id,
      user_message_id: user.id,
      reply_message_id: randomUUID(),
      prompt: user.content,
      provider: 'qwen',
    },
  };
  await assert.rejects(processor.process(job));
  const { execution } = await messages.findOneByOrFail({ id: user.id });
  assert.equal(execution.status, 'failed');
  assert.equal(execution.tools[0].label, '查询当前时间');
  assert.equal(await messages.countBy({ session_id }), 1);
  assert.equal(await processor.process(job), '收到');
  assert.ok((await messages.findBy({ session_id })).every((row) => row.execution === null));
});

test('仅更新计划也保存到本轮执行记录，下一轮普通聊天不继承计划', async (t) => {
  const plan = [{ step: '整理订单', status: 'completed' }];
  const tool_calls = [
    { index: 0, id: 'plan', type: 'function', function: { name: 'update_plan', arguments: JSON.stringify({ plan }) } },
  ];
  const { sessions, messages, processor } = await setup(t, (i) => [{ tool_calls }, '整理完毕', '你好'][i]);
  const { id: session_id } = await sessions.save({ tenant_id: 'test', principal_id: 'test' });
  async function send(prompt) {
    const user = await messages.save({ session_id, role: 'user', content: prompt });
    const reply_message_id = randomUUID();
    await processor.process({
      name: 'prompt',
      data: { session_id, user_message_id: user.id, reply_message_id, prompt, provider: 'qwen' },
    });
    return (await messages.findOneByOrFail({ id: reply_message_id })).execution;
  }
  const execution = await send('整理订单');
  assert.deepEqual(execution.plan, plan);
  assert.deepEqual(execution.tools, []);
  assert.equal(await send('你好'), null);
});

test('个人偏好按身份跨会话读取，只进入本轮模型请求；自动更新与回复一同落库', async (t) => {
  const owner = { tenant_id: randomUUID(), principal_id: randomUUID() };
  const previous = '偏好按周汇总成本';
  const content = '偏好按月汇总成本';
  const tool_calls = [
    {
      index: 0,
      id: 'memory',
      type: 'function',
      function: { name: 'save_memory', arguments: JSON.stringify({ action: 'edit', index: 1, content }) },
    },
  ];
  const { runner, sessions, messages, processor, modelRequests, tools } = await setup(t, (i) =>
    i === 0 ? { tool_calls } : '已收到',
  );
  const { id: session_id } = await sessions.save(owner);
  const [saved] = await runner.query(
    'INSERT INTO agent.memories(tenant_id, principal_id, content, source_message_id) VALUES ($1,$2,$3,$4) RETURNING id',
    [owner.tenant_id, owner.principal_id, previous, randomUUID()],
  );
  async function send(id, prompt) {
    const user = await messages.save({ session_id: id, role: 'user', content: prompt });
    const reply_message_id = randomUUID();
    await processor.process({
      name: 'prompt',
      data: { session_id: id, user_message_id: user.id, reply_message_id, prompt, provider: 'qwen' },
    });
    return (await messages.findOneByOrFail({ id: reply_message_id })).execution;
  }
  const execution = await send(session_id, '我现在偏好按月汇总成本');
  assert.ok(tools[0].some((tool) => tool.function.name === 'save_memory'));
  assert.equal(execution.memory_event.action, 'saved');
  const updated = execution.memory_event.id;
  assert.notEqual(updated, saved.id);
  assert.deepEqual(execution.tools, []);
  assert.equal(modelRequests.length, 2);
  for (const request of modelRequests) {
    const payload = JSON.stringify(request);
    assert.equal(payload.split(previous).length, 2);
    assert.ok(!payload.includes(saved.id));
  }
  const entries = await runner.query('SELECT payload FROM agent.session_entries WHERE session_id=$1', [session_id]);
  assert.ok(!JSON.stringify(entries).includes(previous));
  const other = await sessions.save(owner);
  await send(other.id, '生成报表');
  assert.ok(JSON.stringify(modelRequests.at(-1)).includes(content));
  for (const scope of [
    { ...owner, tenant_id: randomUUID() },
    { ...owner, principal_id: randomUUID() },
  ]) {
    await send((await sessions.save(scope)).id, '我的偏好');
    assert.ok(!JSON.stringify(modelRequests.at(-1)).includes(content));
  }
  await runner.query('DELETE FROM agent.memories WHERE id=$1', [updated]);
  await send(other.id, '重新生成');
  assert.ok(!JSON.stringify(modelRequests.at(-1)).includes(content));
});
