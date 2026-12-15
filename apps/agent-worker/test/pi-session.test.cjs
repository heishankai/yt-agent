const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('Worker 能通过 pi-adapter 创建并释放 Pi 会话', async () => {
  const { createPiSession } = await import('@yt-agent/pi-adapter');
  const cwd = await mkdtemp(join(tmpdir(), 'yt-pi-session-'));

  try {
    const session = await createPiSession(cwd, join(cwd, '.pi-agent'));
    try {
      assert.ok(session.sessionId);
      assert.deepEqual(session.getActiveToolNames(), []);
    } finally {
      session.dispose();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
