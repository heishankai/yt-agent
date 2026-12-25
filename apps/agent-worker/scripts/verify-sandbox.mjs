import assert from 'node:assert/strict';
import { withPiSession } from '@yt-agent/pi-adapter';
import { SandboxCapacity } from '../dist/sandbox-capacity.js';

// 显式执行才会创建计费实例。使用真实的 Pi 工具和 Redis 租约，不请求模型。
const capacity = new SandboxCapacity();
try {
  const sandbox = capacity.forUser({ tenant_id: 'local', principal_id: 'sandbox-smoke' });
  if (!sandbox) throw new Error('请先配置 FC_SANDBOX_API_KEY');

  await withPiSession({ sandbox }, async (session) => {
    const call = async (name, args) => {
      const result = await session.getToolDefinition(name).execute('smoke', args);
      if (result.isError) throw new Error(`沙箱工具 ${name} 执行失败`);
      return result.content[0].text;
    };
    const path = 'data/costs.txt';
    await call('write', { path, content: '100\n150\n' });
    await call('edit', { path, edits: [{ oldText: '150', newText: '200' }] });
    await call('bash', {
      command: `python3 - <<'PY'
import os
from pathlib import Path
assert not {'FC_SANDBOX_API_KEY', 'API_KEY', 'OSS_ACCESS_KEY_SECRET'}.intersection(os.environ)
costs = Path('data/costs.txt').read_text().splitlines()
Path('sum.txt').write_text(str(sum(map(int, costs))))
PY`,
    });
    assert.equal(await call('read', { path: 'sum.txt' }), '300');
  });
  console.log('FC 沙箱验证通过，Pi 写入、编辑、计算、读回合计 300。');
} finally {
  capacity.onModuleDestroy();
}
