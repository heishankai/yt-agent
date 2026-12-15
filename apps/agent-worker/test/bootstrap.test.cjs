require('reflect-metadata');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module.js');
const { AgentRunProcessor } = require('../dist/agent-run.processor.js');

test('Worker 能初始化并关闭应用上下文', async (t) => {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
    abortOnError: false,
  });
  t.after(() => app.close());

  await app.get(AgentRunProcessor).worker.waitUntilReady();
  assert.ok(app.get(AppModule) instanceof AppModule);
});
