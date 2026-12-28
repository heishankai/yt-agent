import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { withPiSession } from '@yt-agent/pi-adapter';
import { sandboxConfig } from '@yt-agent/config';

// 显式执行才会创建计费实例。使用真实的 Pi 工具，不请求模型。
const config = sandboxConfig();
if (!config) throw new Error('请先配置 FC_SANDBOX_API_KEY');

const skills = process.argv.includes('--skills');
if (skills) {
  config.skills_dir = fileURLToPath(new URL('../../../packages/pi-adapter/test/fixtures/skills/', import.meta.url));
}
const csvData = skills ? '省份,运费\n江苏,10.01\n浙江,15\n江苏,10\n' : '运费\n100\n150\n';
const attachments = [{ name: '运费.csv', mime_type: 'text/csv', data: Buffer.from(csvData) }];
const outputs = new Map();
const publish = async (name, bytes) => outputs.set(name, bytes.toString('utf8'));
await withPiSession({ sandbox: { config, publish }, attachments }, async (session) => {
  const call = async (name, args) => {
    const result = await session.getToolDefinition(name).execute('smoke', args);
    if (result.isError) throw new Error(`沙箱工具 ${name} 执行失败`);
    return result.content[0].text;
  };
  if (skills) {
    const dir = '/home/user/skills/freight-summary';
    assert.ok(session.systemPrompt.includes(dir + '/SKILL.md'));
    assert.match(await call('read', { path: dir + '/SKILL.md' }), /scripts\/summary.py/);
    assert.match(await call('read', { path: dir + '/references/metrics.md' }), /四舍五入/);
    const summary = await call('bash', { command: 'python3 ' + dir + '/scripts/summary.py inputs/1.csv' });
    assert.match(summary, /共 3 单，总运费 35.01 元/);
    await call('publish_file', { name: '运费汇总.csv' });
    assert.equal(
      outputs.get('运费汇总.csv'),
      '\uFEFF省份,订单数,总运费,平均运费\r\n江苏,2,20.01,10.01\r\n浙江,1,15.00,15.00\r\n',
    );
    console.log('技能验证通过，脚本和模板已同步，回读 CSV 共 3 单、35.01 元。');
    return;
  }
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
if (!skills) console.log('FC 沙箱验证通过，Pi 写入、编辑、计算、读回合计 300。');
