const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

async function openSession(t, config) {
  const { createPiSession } = await import('@yt-agent/pi-adapter');
  const cwd = await mkdtemp(join(tmpdir(), 'yt-pi-session-'));
  const agentDir = join(cwd, '.pi-agent');
  let session;
  t.after(async () => {
    session?.dispose();
    await session?.modelRuntime.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  session = await createPiSession(cwd, agentDir, undefined, config);
  return { session, agentDir };
}

test('Worker 使用 YT Agent 提示词且默认开放时间与计划工具', async (t) => {
  const { session } = await openSession(t);
  assert.ok(session.sessionId);
  assert.deepEqual(session.getActiveToolNames(), ['get_current_time', 'update_plan']);

  assert.match(session.systemPrompt, /你是 YT Agent/);
  assert.match(session.systemPrompt, /update_plan/);
  assert.doesNotMatch(session.systemPrompt, /You are a coding assistant/);
});

test('时间工具跨日时按北京时间返回正文和结构化结果', async (t) => {
  const { session } = await openSession(t);
  const tool = session.getToolDefinition('get_current_time');
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T17:02:03Z') });
  const { content, details } = await tool.execute('test', {});
  assert.match(details.time, /^2026\/12\/24 0?1:02:03$/);
  assert.deepEqual(content, [{ type: 'text', text: `北京时间 ${details.time}` }]);
});

test('百炼模型按会话在内存中注册，不覆盖其他会话的同名模型', async (t) => {
  const config = { piProvider: 'dashscope', modelId: 'local-test', baseUrl: 'http://127.0.0.1:1/v1' };
  const first = await openSession(t, config);
  const second = await openSession(t, { ...config, baseUrl: 'http://127.0.0.1:2/v1' });
  assert.equal(first.session.modelRuntime.getModel('dashscope', config.modelId).baseUrl, config.baseUrl);
  assert.equal(second.session.model.baseUrl, 'http://127.0.0.1:2/v1');
  assert.equal(first.session.model.contextWindow, 128_000);
  assert.equal(first.session.model.maxTokens, 16_384);
  assert.equal(existsSync(join(first.agentDir, 'models.json')), false);
});
