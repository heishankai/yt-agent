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

test('Worker 能通过 pi-adapter 创建并释放 Pi 会话', async (t) => {
  const { session } = await openSession(t);
  assert.ok(session.sessionId);
  assert.deepEqual(session.getActiveToolNames(), []);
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
