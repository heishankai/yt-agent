const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { DataSource } = require('typeorm');
const { AgentSession, AgentMessage, postgresOptions } = require('@yt-agent/database');
const { SessionRunService } = require('../dist/session-run.service.js');
const { AgentRunProcessor } = require('../dist/agent-run.processor.js');

async function setup(t, replyForRequest = () => '相同回复') {
  const modelRequests = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    modelRequests.push(JSON.parse(Buffer.concat(body).toString()).messages);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const reply = replyForRequest(modelRequests.length - 1);
    const { content, usage } = typeof reply === 'string' ? { content: reply } : reply;
    const chunk = { usage, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }] };
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  // Node 的测试运行器为本文件使用单独的进程。
  process.env.BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.API_KEY = 'local-test';
  process.env.MODAL = 'local-test';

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
  const processor = new AgentRunProcessor(new SessionRunService(runner.manager));
  return { runner, sessions, messages, processor, modelRequests };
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
      data: {
        session_id: session.id,
        user_message_id: user.id,
        reply_message_id: randomUUID(),
        prompt,
      },
    });
    assert.equal(reply, expected);
  }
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
