import type { SourceVerifier } from '../verification.js';
import { createHash } from 'node:crypto';

/**
 * 把单元格按纯文本展示，不能用表格内容注入链接、图片或额外的行列。
 * @param text 单元格数据。
 * @returns 单行 Markdown 文本。
 */
function plain(text: string) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\\|`_*{}[\]<>()!~&$]/g, '\\$&')
    .trim();
}

/**
 * 只接受检索工具提供的网页地址。忽略跟踪参数和括号编码差异。
 * @param text 原文地址。
 * @returns 用于比较的地址。
 */
function normalize(text: string) {
  const url = URL.parse(text);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  url.searchParams.delete('utm_source');
  return url.href.replaceAll('(', '%28').replaceAll(')', '%29');
}

/**
 * 用已读回的交付字节核对沙箱摘要。每份文件最多展示首张表 6 行、10 列。
 * @param name 交付文件名。
 * @param data 实际上传内容。
 * @param stdout 沙箱检查结果。
 * @param sources 本轮供应商返回的网址。
 * @param verifier 本轮正文核验器。
 * @param signal 取消信号。
 * @returns 可直接持久化并展示的文件预览。
 */
export async function sheetReport(
  name: string,
  data: Buffer,
  stdout: string,
  sources: Set<string>,
  verifier: SourceVerifier,
  signal: AbortSignal,
) {
  const invalid = new Error('无法核对成品表格，请确认表格可读且已保存完毕后再交付');
  if (stdout.length > 200_000) throw invalid;
  let sample;
  try {
    sample = JSON.parse(stdout);
  } catch {
    throw invalid;
  }
  if (sample?.digest !== createHash('sha256').update(data).digest('hex') || !Array.isArray(sample.rows)) throw invalid;
  const urls = new Map([...sources].map((href) => [normalize(href), href]));
  const lines: string[][] = [];
  const evidence: { row: number; href: string; fields: [string, string][] }[] = [];
  const headers: string[] = [];
  let unverified = false;
  for (const row of sample.rows.slice(0, 6)) {
    if (!Array.isArray(row)) throw invalid;
    const cells: string[] = [];
    const fields: [string, string][] = [];
    const rowLinks = new Set<string>();
    for (const cell of row.slice(0, 10)) {
      if (!Array.isArray(cell) || typeof cell[0] !== 'string') throw invalid;
      const [value, target] = cell;
      const label = plain(value.slice(0, 240));
      if (!lines.length) headers.push(value);
      else fields.push([headers[cells.length] ?? '', value]);
      const link = target || (/^https?:\/\//i.test(value.trim()) ? value.trim() : null);
      if (!link) {
        cells.push(label);
        continue;
      }
      const key = typeof link === 'string' && normalize(link);
      const href = key && urls.get(key);
      if (!href) {
        if (urls.size) {
          throw new Error(
            '预览中的链接与本轮检索来源不符。请核对同一条记录，无法核实则标注未核实，不要另换项目。可核对的来源为 ' +
              [...sources].slice(0, 10).join(' '),
          );
        }
        unverified = true;
        cells.push('链接未核实');
      } else {
        rowLinks.add(href);
        cells.push('[' + (label && !normalize(value) ? label : '查看原文') + '](' + href + ')');
      }
    }
    lines.push(cells);
    for (const href of rowLinks) evidence.push({ row: lines.length, href, fields });
  }
  const width = Math.max(0, ...lines.map((row) => row.length));
  if (!width) throw invalid;
  const table = lines.map((row) => '| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |');
  table.splice(1, 0, '|' + ' --- |'.repeat(width));
  const checks = await Promise.all(
    evidence.map(
      async ({ row, href, fields }) =>
        '第' + row + '行（' + new URL(href).hostname + '）' + (await verifier.check(href, fields, signal)),
    ),
  );
  const note = unverified
    ? '检索服务未返回可核对的网址，表内链接尚未核实。'
    : checks.length
      ? '来源核对（仅限所列字段）\n\n' + [...new Set(checks)].join('  \n')
      : '预览未提供可核对的原文链接，内容未核实。';
  return '**' + plain(name) + '** 已生成，以下为表格预览（最多 6 行、10 列）。\n\n' + table.join('\n') + '\n\n' + note;
}
