const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AgentRunProcessor } = require('../dist/agent-run.processor.js');

test('Worker 收到未知任务时抛出错误，并指出任务名', async () => {
  const processor = new AgentRunProcessor();

  await assert.rejects(() => processor.process({ name: 'unknown-task' }), { message: '未知任务：unknown-task' });
});
