const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AgentRunProcessor } = require('../dist/agent-run.processor.js');
const { UnrecoverableError } = require('bullmq');
const { rethrowPreparationError, RetryableDatabaseError } = require('../dist/database-retry.js');
const { ChatLeaseLost } = require('../dist/chat-lease.js');

test('Worker 收到未知任务时抛出错误，并指出任务名', async () => {
  const processor = new AgentRunProcessor();

  await assert.rejects(() => processor.process({ name: 'unknown-task' }), { message: '未知任务：unknown-task' });
});

test('仅生成前的数据库临时故障允许 BullMQ 自动重试', async () => {
  const job = { name: 'prompt', data: { session_id: 's', reply_message_id: 'r', prompt: 'test' } };
  const connectionError = Object.assign(new Error('断开'), { code: 'ECONNRESET' });
  const process = (run) => new AgentRunProcessor({ run }).process(job);
  await assert.rejects(
    process(() => rethrowPreparationError(connectionError)),
    RetryableDatabaseError,
  );
  await assert.rejects(
    process(() => rethrowPreparationError(Object.assign(new Error(), { code: '23505' }))),
    UnrecoverableError,
  );
  for (const error of [connectionError, new Error('模型配置错误'), new ChatLeaseLost()]) {
    await assert.rejects(
      process(async () => {
        throw error;
      }),
      UnrecoverableError,
    );
  }
});
