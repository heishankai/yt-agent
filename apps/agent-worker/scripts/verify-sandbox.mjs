import assert from 'node:assert/strict';
import { withPiSession } from '@yt-agent/pi-adapter';
import { sandboxConfig } from '@yt-agent/config';

// 显式执行才会创建计费实例。使用真实的 Pi 工具，不请求模型。
const config = sandboxConfig();
if (!config) throw new Error('请先配置 FC_SANDBOX_API_KEY');

const attachments = [{ name: '运费.csv', mime_type: 'text/csv', data: Buffer.from('运费\n100\n150\n') }];
await withPiSession({ sandbox: { config }, attachments }, async (session) => {
  const call = async (name, args) => {
    const result = await session.getToolDefinition(name).execute('smoke', args);
    if (result.isError) throw new Error(`沙箱工具 ${name} 执行失败`);
    return result.content[0].text;
  };
  const path = 'data/costs.txt';
  const csv = await call('read', { path: 'inputs/1.csv' });
  assert.match(csv, /^运费\n100\n150/);
  await call('write', { path, content: csv.slice(csv.indexOf('\n') + 1) });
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
  if (config.office_bundle) await call('prepare_office', {});
  if (config.office_bundle || process.argv.includes('--office')) {
    await call('bash', {
      command: `python3 - <<'PY'
import pandas as pd, docx, pptx, pymupdf, pdfplumber, xlsxwriter
from matplotlib import font_manager
font_manager.findfont('Noto Sans SC',fallback_to_default=False)
df = pd.read_csv('inputs/1.csv')
df.to_excel('运费.xlsx',index=False,engine='xlsxwriter')
assert pd.read_excel('运费.xlsx')['运费'].sum() == 250
PY`,
    });
    console.log('Office、PDF、中文字体和 Excel 读写验证通过。');
  }
});
console.log('FC 沙箱验证通过，Pi 写入、编辑、计算、读回合计 300。');
