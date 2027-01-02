const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { replyEvents } = require('../dist/modules/jobs/reply-events.js');
const { parseDelta } = require('../dist/modules/jobs/reply-subscriber.js');

test('工具预览只允许公开状态，错误字段和非法状态不影响正文', () => {
  const tool = { tool_call_id: 'clock', label: '查询当前时间', status: 'failed', started_at: 1234, duration_ms: 24 };
  const packet = { attempt: 1, seq: 0, delta: '请稍后再试' };
  const tools = [{ ...tool, args: {}, result: '内部诊断' }, null, { ...tool, status: 'unknown' }];
  assert.deepEqual(parseDelta(JSON.stringify({ ...packet, tools })), { ...packet, tools: [tool] });
  const stopped = { tool_call_id: 'stop', label: '执行代码', status: 'cancelled' };
  assert.deepEqual(
    parseDelta(JSON.stringify({ ...packet, tools: [{ ...stopped, started_at: 'x', duration_ms: -1 }] })).tools,
    [stopped],
  );
});

test('同一回复重试时重置预览，重复、漏序和过期片段不会拼进新正文', async (t) => {
  let receive;
  const close = t.mock.fn();
  const stream = replyEvents(
    {
      listen(channel, listener) {
        assert.equal(channel, 'yt-agent:reply:reply-id');
        receive = listener;
        return { ready: Promise.resolve(), close };
      },
    },
    'reply-id',
    async () => 'active',
    async () => [],
  );
  const frames = [];
  stream.on('data', (frame) => frames.push(frame.toString()));
  await once(stream, 'data');
  receive({ attempt: 1, seq: 0, delta: '第一次' });
  receive({ attempt: 1, seq: 0, delta: '重复' });
  receive({ attempt: 1, seq: 2, delta: '漏序' });
  receive({ attempt: 2, seq: 0, delta: '换行\n继续' });
  receive({ attempt: 1, seq: 1, delta: '上轮迟到' });
  receive({ attempt: 2, seq: 1, delta: '结束' });
  stream.destroy();
  await once(stream, 'close');
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(frames, [
    'event: state\ndata: {"state":"active"}\n\n',
    'event: delta\ndata: {"delta":"第一次"}\n\n',
    'event: reset\ndata: {}\n\n',
    'event: delta\ndata: {"delta":"换行\\n继续"}\n\n',
    'event: delta\ndata: {"delta":"结束"}\n\n',
  ]);
});

test('恢复期间收到的广播与缓存重叠时，首段不重复且不漏后续正文', async () => {
  const packet = (seq, delta) => ({ attempt: 1, seq, delta });
  let receive;
  const stream = replyEvents(
    {
      listen(_, listener) {
        receive = listener;
        return { ready: Promise.resolve(), close() {} };
      },
    },
    'reply-id',
    async () => 'completed',
    async () => {
      receive(packet(1, '乙'));
      receive(packet(2, '丙'));
      return [packet(0, '甲'), packet(1, '乙')].map((item) => JSON.stringify(item));
    },
  );
  assert.equal(
    (await Array.fromAsync(stream)).join(''),
    'event: delta\ndata: {"delta":"甲乙丙"}\n\nevent: state\ndata: {"state":"completed"}\n\n',
  );
});

test('恢复超过缓冲区的长回复后，继续接收后续增量和完成状态', async () => {
  const delta = '长回复'.repeat(16000);
  let receive;
  const stream = replyEvents(
    {
      listen(_, listener) {
        receive = listener;
        return { ready: Promise.resolve(), close() {} };
      },
    },
    'reply-id',
    async () => 'completed',
    async () => [JSON.stringify({ attempt: 1, seq: 0, delta })],
  );
  await once(stream, 'readable');
  receive({ attempt: 1, seq: 1, delta: '尾段' });
  const frames = (await Array.fromAsync(stream)).join('');
  assert.ok(frames.includes(delta));
  assert.match(frames, /尾段[\s\S]+completed/);
});

test('订阅失败时结束 SSE 并释放监听，让客户端回退到状态查询', async (t) => {
  const close = t.mock.fn();
  const stream = replyEvents(
    { listen: () => ({ ready: Promise.reject(new Error('断线')), close }) },
    'reply-id',
    async () => 'active',
    async () => [],
  );
  assert.deepEqual(await Array.fromAsync(stream), []);
  assert.equal(close.mock.callCount(), 1);
});

test('页面关闭后，即使状态查询刚刚返回也不会继续推送或重复退订', async (t) => {
  const close = t.mock.fn();
  const query = Promise.withResolvers();
  const started = Promise.withResolvers();
  const stream = replyEvents(
    { listen: () => ({ ready: Promise.resolve(), close }) },
    'reply-id',
    () => {
      started.resolve();
      return query.promise;
    },
    async () => [],
  );
  const data = t.mock.fn();
  stream.on('data', data);
  await started.promise;
  stream.destroy();
  await once(stream, 'close');
  query.resolve('active');
  await query.promise;
  assert.equal(data.mock.callCount(), 0);
  assert.equal(close.mock.callCount(), 1);
});

test('计划只公开步骤与状态，无效计划整份丢弃，保留同批正文', () => {
  const packet = { attempt: 1, seq: 0, delta: '正文' };
  const step = { step: '核对表格', status: 'in_progress' };
  const parse = (plan) => parseDelta(JSON.stringify({ ...packet, plan }));
  assert.deepEqual(parse([{ ...step, args: '内部参数' }]), { ...packet, plan: [step] });
  for (const invalid of [
    [],
    [null],
    [step, step],
    [{ ...step, step: ' ' }],
    [{ ...step, step: '长'.repeat(121) }],
    [{ ...step, status: 'failed' }],
    Array(13).fill({ ...step, status: 'pending' }),
  ]) {
    assert.deepEqual(parse(invalid), packet);
  }
});

test('恢复只发送当前尝试的最新计划，计划无需伴随正文', async () => {
  const plan = [{ step: '生成报表', status: 'in_progress' }];
  const stream = replyEvents(
    { listen: () => ({ ready: Promise.resolve(), close() {} }) },
    'reply-id',
    async () => 'completed',
    async () =>
      [
        { attempt: 1, seq: 0, delta: '', plan: [{ step: '旧计划', status: 'pending' }] },
        { attempt: 1, seq: 1, delta: '', plan },
        { attempt: 1, seq: 0, delta: '', plan: [{ step: '过期', status: 'pending' }] },
      ].map((item) => JSON.stringify(item)),
  );
  const body = (await Array.fromAsync(stream)).join('');
  assert.match(body, /生成报表/);
  assert.doesNotMatch(body, /旧计划|过期/);
});

test('压缩只透传合法状态，重连合并最新进度，重试清除旧标记', async () => {
  const packet = { attempt: 1, seq: 0, delta: '' };
  const parse = (compaction) => parseDelta(JSON.stringify({ ...packet, compaction, summary: '私有摘要' }));
  assert.deepEqual(parse({ summary: '私有摘要' }), packet);
  assert.deepEqual(parse('unknown'), packet);
  for (const compaction of ['running', 'completed', 'cancelled', 'failed']) {
    assert.deepEqual(parse(compaction), { ...packet, compaction });
  }
  const replay = async (...packets) => {
    const stream = replyEvents(
      { listen: () => ({ ready: Promise.resolve(), close() {} }) },
      'reply-id',
      async () => 'completed',
      async () => packets.map((p) => JSON.stringify(p)),
    );
    return (await Array.fromAsync(stream)).join('');
  };
  const start = parse('running');
  const end = { ...parse('completed'), seq: 1 };
  assert.match(await replay(start), /"compaction":"running"/);
  const body = await replay(start, end, start);
  assert.match(body, /"compaction":"completed"/);
  assert.doesNotMatch(body, /running|私有摘要/);
  assert.doesNotMatch(await replay(start, end, { ...packet, attempt: 2, delta: '重试' }), /compaction/);
});
