import { createHash } from 'node:crypto';
import { webLink } from '../web-search.js';

/** 单元格仅展示单行文本，转义可能改变表格结构的 Markdown 字符。 */
function plain(text: string) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\\|`_*{}[\]<>()!~&$]/g, '\\$&')
    .trim();
}

const invalidReport = '无法核对成品表格，请确认表格可读且已保存完毕后再交付';

function formatCell(cell: unknown) {
  if (!Array.isArray(cell) || typeof cell[0] !== 'string') throw new Error(invalidReport);
  const [value, target] = cell;
  const label = plain(value.slice(0, 240));
  if (!target && !/^https?:\/\//i.test(value.trim())) return label;
  const link = webLink(target || value);
  if (!link) return target ? label : '链接已省略';
  return `[${target && label ? label : '查看原文'}](${link.href})`;
}

/** 预览只取成品首张可见表的前 6 行、10 列，摘要必须与交付字节一致。 */
export function sheetReport(name: string, data: Buffer, stdout: string) {
  if (stdout.length > 200_000) throw new Error(invalidReport);
  let sample;
  try {
    sample = JSON.parse(stdout);
  } catch {
    throw new Error(invalidReport);
  }
  if (sample?.digest !== createHash('sha256').update(data).digest('hex') || !Array.isArray(sample.rows)) {
    throw new Error(invalidReport);
  }

  const lines: string[][] = [];
  for (const row of sample.rows.slice(0, 6)) {
    if (!Array.isArray(row)) throw new Error(invalidReport);
    lines.push(row.slice(0, 10).map(formatCell));
  }
  const width = Math.max(0, ...lines.map((row) => row.length));
  if (!width) throw new Error(invalidReport);
  const table = lines.map((row) => '| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |');
  table.splice(1, 0, '|' + ' --- |'.repeat(width));
  return `**${plain(name)}** 已生成，以下为表格预览（最多 6 行、10 列）。\n\n${table.join('\n')}`;
}
