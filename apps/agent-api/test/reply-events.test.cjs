const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { replyEvents } = require('../dist/modules/jobs/reply-events.js');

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

test('订阅失败时结束 SSE 并释放监听，让客户端回退到状态查询', async (t) => {
  const close = t.mock.fn();
  const stream = replyEvents(
    { listen: () => ({ ready: Promise.reject(new Error('断线')), close }) },
    'reply-id',
    async () => 'active',
  );
  assert.deepEqual(await Array.fromAsync(stream), []);
  assert.equal(close.mock.callCount(), 1);
});

test('页面关闭后，即使状态查询刚刚返回也不会继续推送或重复退订', async (t) => {
  const close = t.mock.fn();
  const query = Promise.withResolvers();
  const started = Promise.withResolvers();
  const stream = replyEvents({ listen: () => ({ ready: Promise.resolve(), close }) }, 'reply-id', () => {
    started.resolve();
    return query.promise;
  });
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
