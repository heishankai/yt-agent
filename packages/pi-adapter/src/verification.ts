import dns from 'node:dns/promises';
import https from 'node:https';
import { Parser } from 'htmlparser2';
import ipaddr from 'ipaddr.js';
import { verificationHosts } from '@yt-agent/config';

/**
 * 仅访问已批准的 HTTPS 主机，固定公开 IPv4 地址，禁止跟随跳转或携带登录态。
 * @param url 来自检索供应商的候选页面。
 * @param signal 核验超时或本轮停止信号。
 * @returns 限长网页的可见文字，无法读取时由上层降级。
 */
async function readPage(url: URL, signal: AbortSignal) {
  const addresses = await dns.lookup(url.hostname, { family: 4, all: true });
  const address = addresses[0]?.address;
  if (!address || addresses.some((a) => ipaddr.parse(a.address).range() !== 'unicast')) return '';
  signal.throwIfAborted();
  const body = await new Promise<string>((resolve, reject) => {
    const req = https.get(
      url,
      {
        agent: false,
        family: 4,
        signal,
        lookup: (_host, _options, done) => done(null, address, 4),
        headers: { Accept: 'text/html, text/plain', 'Accept-Encoding': 'identity' },
      },
      (res) => {
        res.on('error', reject);
        if (res.statusCode !== 200 || !/^text\/(html|plain)\b/i.test(res.headers['content-type'] ?? '')) {
          res.destroy();
          return resolve('');
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 1_000_000) {
            res.destroy();
            resolve('');
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      },
    );
    req.on('error', reject);
  });
  const text: string[] = [];
  let skip = 0;
  const hidden = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head']);
  new Parser({
    onopentag(name, attrs) {
      if (skip || hidden.has(name) || 'hidden' in attrs || attrs['aria-hidden'] === 'true') skip++;
    },
    onclosetag() {
      if (skip) skip--;
    },
    ontext(part) {
      if (!skip) text.push(part);
    },
  }).end(body);
  return text.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * 将中英文年月日转为可直接比较的格式，不使用时区转换。
 * @param text 页面或回答中的文本。
 * @returns 统一的日期和紧凑文本。
 */
function compact(text: string) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(
      /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/g,
      (_, m: string, d: string, y: string) => y + '-' + (months.indexOf(m) + 1) + '-' + d,
    )
    .replace(
      /(\d{4})\s*[-年./]\s*(\d{1,2})\s*[-月./]\s*(\d{1,2})日?/g,
      (_, y: string, m: string, d: string) => y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0'),
    )
    .replace(/\s+/g, '');
}

/** 单轮最多核对三个页面，不向模型传输网页正文，不跨用户共享缓存。 */
export class SourceVerifier {
  private readonly hosts = verificationHosts();
  private readonly pages = new Map<string, Promise<string>>();

  /**
   * 仅检查页面包含的文字。发布日期和截止日分别匹配各自的标签。
   * @param href 已在检索返回集合内的网址。
   * @param fields 待检查的明文表头和单元格。
   * @param signal 取消信号。
   * @returns 可展示的核验范围与结果。
   */
  async check(href: string, fields: [string, string][], signal?: AbortSignal) {
    const url = URL.parse(href);
    if (
      !url ||
      href.length > 2048 ||
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !this.hosts.has(url.hostname)
    )
      return '仅匹配检索来源，正文未核实';
    let pending = this.pages.get(url.href);
    if (!pending) {
      if (this.pages.size >= 3) return '超出本轮正文核验上限，未核实';
      const timeout = AbortSignal.timeout(4500);
      const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
      pending = Promise.race([
        readPage(url, stop),
        new Promise<string>((resolve) => stop.addEventListener('abort', () => resolve(''), { once: true })),
      ])
        .then(compact)
        .catch(() => '');
      this.pages.set(url.href, pending);
    }
    const text = await pending;
    signal?.throwIfAborted();
    if (!text) return '未获取可读正文，未核实';
    const matched: string[] = [],
      missing: string[] = [];
    for (const [header, raw] of fields) {
      const value = compact(raw);
      if (!value || /未核实|待确认|未知/.test(value)) continue;
      if (/标题|项目名称|版本/.test(header) && value.length >= 4) {
        const label = header.includes('版本') ? '版本' : '标题';
        (text.includes(value) ? matched : missing).push(label);
      } else if (/截止|发布|日期|时间/.test(header)) {
        const deadline = header.includes('截止');
        const published = header.includes('发布');
        const label = deadline ? '截止时间' : published ? '发布日期' : '日期';
        const date = value.match(/^(\d{4}-\d{2}-\d{2})(?:[t]?(\d{1,2}:\d{2}(?::\d{2})?))?$/);
        const marker = deadline
          ? /(?:报名截止(?:时间|日期)?|报名时间截至|报名截止至|registrationdeadline)[:：]?/g
          : published
            ? /(?:发布(?:时间|日期)|发布日期为|releasedate|publishedon)[:：]?/g
            : null;
        const found =
          date &&
          (marker
            ? [...text.matchAll(marker)].some((m) =>
                text.slice(m.index + m[0].length).startsWith(date[1]! + (date[2] ?? '')),
              )
            : text.includes(value));
        (found ? matched : missing).push(label);
      }
    }
    return (
      [matched.length ? '正文匹配' + matched.join('、') : '', missing.length ? '未核实' + missing.join('、') : '']
        .filter(Boolean)
        .join('，') || '已读取正文，具体内容未核实'
    );
  }
}
