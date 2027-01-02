const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createReplyStream } = require('../dist/reply-stream.js');

test('首段立即发出，后续片段按顺序合并，结束前清空缓冲区', async () => {
  const sent = [];
  const gate = Promise.withResolvers();
  const stream = createReplyStream(2, async (packet) => {
    sent.push(packet);
    await gate.promise;
    return 1;
  });
  stream.write('第一段');
  await Promise.resolve();
  assert.deepEqual(sent, [{ attempt: 2, seq: 0, delta: '第一段' }]);
  stream.write('第二段');
  stream.write('第三段');
  const flush = stream.flush();
  assert.equal(sent.length, 1);
  gate.resolve();
  await flush;
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], { attempt: 2, seq: 1, delta: '第二段第三段' });
});

test('工具开始立即发布，慢连接下结束事件和正文共用有序缓冲区', async () => {
  const sent = [];
  const gate = Promise.withResolvers();
  const stream = createReplyStream(1, async (packet) => {
    sent.push(packet);
    await gate.promise;
  });
  const start = { tool_call_id: 'a', label: '查询当前时间', status: 'running' };
  const end = { ...start, status: 'completed' };
  stream.write(start);
  assert.deepEqual(sent, [{ attempt: 1, seq: 0, delta: '', tools: [start] }]);
  stream.write(end);
  stream.write('现在');
  stream.write('是');
  gate.resolve();
  await stream.flush();
  assert.deepEqual(sent[1], { attempt: 1, seq: 1, delta: '现在是', tools: [end] });
});

test('预览发布异常时停止推送，任务本身仍可结束', async () => {
  let calls = 0;
  const stream = createReplyStream(1, async () => {
    calls++;
    throw new Error('测试断线');
  });
  stream.write('你好');
  await stream.flush();
  stream.write('再见');
  await stream.flush();
  assert.equal(calls, 1);
});

test('发布较慢时按顺序发送后续批次，重复 flush 不会重复发布', async () => {
  const first = Promise.withResolvers();
  const sent = [];
  const stream = createReplyStream(1, async (packet) => {
    sent.push(packet);
    if (packet.seq === 0) await first.promise;
    return 1;
  });
  stream.write('第一批');
  stream.write('文'.repeat(2048));
  stream.write('末尾');
  const pending = Promise.all([stream.flush(), stream.flush()]);
  assert.equal(sent.length, 1);
  first.resolve();
  await pending;
  assert.deepEqual(
    sent.map(({ seq, delta }) => [seq, delta]),
    [
      [0, '第一批'],
      [1, '文'.repeat(2048) + '末尾'],
    ],
  );
});

test('待发片段超过缓冲上限时停止预览，不发送残缺的后文', async () => {
  const sent = [];
  const stream = createReplyStream(1, async ({ delta }) => sent.push(delta));
  stream.write('开头');
  stream.write('文'.repeat(65_536));
  stream.write('超限');
  await stream.flush();
  stream.write('后文');
  await stream.flush();
  assert.deepEqual(sent, ['开头']);
});

test('并行工具分别计时，取消未完成步骤，丢弃内部数据和迟到事件', (t) => {
  const { trackExecution } = require('../dist/execution.js');
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const events = [];
  const trace = trackExecution((step) => events.push(step));
  const a = { tool_call_id: 'a', label: '执行代码', status: 'running' };
  const b = { ...a, tool_call_id: 'b' };
  trace.update({ ...a, args: 'private' });
  now += 10;
  trace.update(b);
  now += 20;
  trace.update({ ...b, status: 'completed', result: 'secret' });
  now += 10;
  assert.deepEqual(trace.finish('cancelled'), {
    status: 'cancelled',
    duration_ms: 40,
    tools: [
      { ...a, status: 'cancelled', started_at: 1000, duration_ms: 40 },
      { ...b, status: 'completed', started_at: 1010, duration_ms: 20 },
    ],
  });
  trace.update({ ...a, status: 'completed' });
  assert.equal(events.length, 3);
  assert.doesNotMatch(JSON.stringify(events), /private|secret/);
});

test('计划快照去重，慢连接只发最新版本，取消后保留真实进度', async (t) => {
  const { trackExecution } = require('../dist/execution.js');
  const sent = [];
  const gate = Promise.withResolvers();
  const stream = createReplyStream(1, async (packet) => {
    sent.push(packet);
    await gate.promise;
  });
  const publish = t.mock.fn(stream.write);
  const trace = trackExecution(publish);
  const plan = [{ step: '检查数据', status: 'pending' }];
  const latest = [{ step: '核对订单', status: 'in_progress' }];
  trace.updatePlan(plan);
  trace.updatePlan(structuredClone(plan));
  stream.write('处理中');
  trace.updatePlan([{ ...plan[0], status: 'in_progress' }]);
  trace.updatePlan(latest);
  const result = trace.finish('cancelled');
  trace.updatePlan(plan);
  gate.resolve();
  await stream.flush();
  assert.equal(publish.mock.callCount(), 3);
  assert.deepEqual(result.plan, latest);
  assert.deepEqual(result.tools, []);
  assert.deepEqual(
    sent.map(({ delta, plan }) => ({ delta, plan })),
    [
      { delta: '', plan },
      { delta: '处理中', plan: latest },
    ],
  );
});

test('压缩状态独立推送并去重，终止后不留下运行中的标记', async () => {
  const { trackExecution } = require('../dist/execution.js');
  const sent = [];
  const stream = createReplyStream(1, async (packet) => sent.push(packet));
  const trace = trackExecution(stream.write);
  trace.updateCompaction('running');
  trace.updateCompaction('running');
  await stream.flush();
  trace.updateCompaction('failed');
  assert.equal(trace.finish('completed').compaction, 'failed');
  trace.updateCompaction('completed');
  await stream.flush();
  assert.deepEqual(sent, [
    { attempt: 1, seq: 0, delta: '', compaction: 'running' },
    { attempt: 1, seq: 1, delta: '', compaction: 'failed' },
  ]);
  for (const status of ['cancelled', 'failed']) {
    const interrupted = trackExecution();
    interrupted.updateCompaction('running');
    assert.equal(interrupted.finish(status).compaction, status);
  }
});
