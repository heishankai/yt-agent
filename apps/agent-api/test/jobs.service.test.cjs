const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JobsService } = require('../dist/modules/jobs/jobs.service.js');
const { randomUUID } = require('node:crypto');
const { Queue, Worker, UnrecoverableError } = require('bullmq');

test('并发重试只将原失败任务入队一次，其他会话无法重试', async (t) => {
  const name = 'retry-test-' + randomUUID();
  const connection = { host: process.env.REDIS_HOST ?? '127.0.0.1', port: Number(process.env.REDIS_PORT ?? 6379) };
  const queue = new Queue(name, { connection });
  const worker = new Worker(name, null, { connection, autorun: false });
  t.after(async () => {
    await worker.close();
    try {
      await queue.obliterate({ force: true });
    } finally {
      await queue.close();
    }
  });
  const service = new JobsService(queue);
  const data = { session_id: 'a', user_message_id: randomUUID(), reply_message_id: randomUUID(), prompt: '你好' };
  const { job_id } = await service.submitPrompt(data);
  const first = await worker.getNextJob('first', { block: false });
  assert.equal(first.opts.attempts, 4);
  assert.deepEqual(first.opts.backoff, { type: 'exponential', delay: 2000 });
  await first.moveToFailed(new UnrecoverableError('模型重试已耗尽'), 'first', false);
  await assert.rejects(service.retryRun(job_id, 'b'), { status: 404 });
  assert.equal(await first.getState(), 'failed');
  await Promise.all([service.retryRun(job_id, 'a'), service.retryRun(job_id, 'a')]);
  assert.equal(await queue.getWaitingCount(), 1);
  const retry = await worker.getNextJob('retry', { block: false });
  assert.equal(retry.id, job_id);
  assert.equal(retry.attemptsMade, 0);
  assert.equal(retry.attemptsStarted, 2);
  assert.deepEqual(retry.data, data);
  await retry.moveToCompleted('收到', 'retry', false);
  await service.retryRun(job_id, 'a');
  assert.equal(await retry.getState(), 'completed');
  assert.equal(await queue.getWaitingCount(), 0);
});

test('提交和查询任务都通过 job_id 返回任务编号', async () => {
  const job = { id: '42', returnvalue: 'pong' };
  const service = new JobsService({
    add: async () => job,
    getJobState: async () => 'completed',
    getJob: async () => job,
  });

  assert.deepEqual(await service.submitPing(), { job_id: '42' });
  assert.deepEqual(await service.submitPrompt({ prompt: '你好' }), { job_id: '42' });
  assert.deepEqual(await service.getJob('42'), {
    job_id: '42',
    state: 'completed',
    result: 'pong',
  });
});

test('提交会话任务时将 session_id 和 prompt 一起放入队列', async () => {
  const data = {
    session_id: 'f0ca4ec1-408d-4e3d-b79a-fb211bde0942',
    prompt: '你好',
  };

  const calls = [];
  const service = new JobsService({
    add: async (name, payload) => {
      calls.push({ name, payload });
      return { id: '43' };
    },
  });

  const result = await service.submitPrompt(data);

  assert.deepEqual(calls, [{ name: 'prompt', payload: data }]);
  assert.deepEqual(result, { job_id: '43' });
});

test('失败任务仅返回面向用户的说明，并校验会话归属', async () => {
  for (const [failedReason, expected] of [
    ['模型返回了空文本', '模型未返回回复内容，请稍后再试。'],
    ['缺少 BASE_URL、API_KEY 或 MODAL', '模型配置异常，请联系管理员检查配置。'],
    ['Pi 未选中配置的模型：内部模型名', '模型配置异常，请联系管理员检查配置。'],
    ['上游服务返回内部调试信息', '本次任务未能完成，请稍后再试。'],
  ]) {
    const service = new JobsService({
      getJobState: async () => 'failed',
      getJob: async () => ({ data: { session_id: 'a' }, failedReason }),
    });
    assert.deepEqual(await service.getJob('42', 'a'), {
      job_id: '42',
      state: 'failed',
      result: null,
      failure_message: expected,
    });
    await assert.rejects(service.getJob('42', 'b'), { message: '任务不存在' });
  }
});

test('升级前提交的任务只能从转换后的聊天查询和重试', async () => {
  const job = { name: 'prompt', data: { session_id: 'old', branch_id: 'converted' }, retry: async () => {} };
  const service = new JobsService({ getJob: async () => job, getJobState: async () => 'failed' });
  assert.equal((await service.getJob('43', 'converted')).state, 'failed');
  assert.deepEqual(await service.retryRun('43', 'converted'), { job_id: '43' });
  await assert.rejects(service.getJob('43', 'old'), { status: 404 });
  await assert.rejects(service.retryRun('43', 'old'), { status: 404 });
});
