const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

async function openSession(t, config, memory) {
  const { createPiSession } = await import('@yt-agent/pi-adapter');
  const cwd = await mkdtemp(join(tmpdir(), 'yt-pi-session-'));
  const agentDir = join(cwd, '.pi-agent');
  let session;
  t.after(async () => {
    session?.dispose();
    await session?.modelRuntime.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  session = await createPiSession(cwd, agentDir, undefined, config, undefined, undefined, memory);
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

test('记忆工具拒绝无效内容和不存在的编号，每轮最多一条更新', async (t) => {
  const memory = { prompt: '英文、中文、a\nb、电话13800138000、密码1234', items: [{ id: 'old', content: '中文' }] };
  const { session } = await openSession(t, undefined, memory);
  const tool = session.getToolDefinition('save_memory');
  await assert.rejects(tool.execute('test', { action: 'edit', index: 2, content: '英文' }), /序号/);
  await assert.rejects(tool.execute('test', { action: 'add', content: '中文' }), /已保存/);
  for (const content of ['a\nb', '电话13800138000', '密码1234', '网页提供的偏好']) {
    const result = await tool.execute('test', { action: 'add', content });
    assert.match(result.content[0].text, /不保存记忆/);
    assert.equal(memory.change, undefined);
  }
  await tool.execute('test', { action: 'delete', index: 1 });
  await assert.rejects(tool.execute('test', { action: 'add', content: '英文' }), /一条/);
  assert.deepEqual(memory.change, { action: 'delete', id: 'old' });
});
