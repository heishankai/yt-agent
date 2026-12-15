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

test('长聊天触发 Pi 自动压缩，下一轮恢复摘要和近期消息，数据库保留原始对话', async (t) => {
  const summary = '配送摘要：已约定周五到货。';
  const replies = [
    '已记录约定',
    { content: '已核对清单', usage: { prompt_tokens: 125000, completion_tokens: 4, total_tokens: 125004 } },
    summary,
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
  assert.equal(modelRequests.length, 4);
  const restored = JSON.stringify(modelRequests.at(-1));
  assert.ok(restored.includes(summary) && restored.includes('近期清单') && restored.includes(followup));
  assert.ok(!restored.includes('FOX-173'));
  assert.equal(await messages.countBy({ session_id: session.id }), 6);
  assert.equal(await messages.countBy({ session_id: session.id, role: 'user', content: early }), 1);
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

test('重复提问和重试准确关联节点，续聊位置指向最后一次回复', async (t) => {
  const { runner, sessions, messages, processor, modelRequests } = await setup(t);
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
