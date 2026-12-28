import { defineTool } from '@earendil-works/pi-coding-agent';
import { ATTACHMENT_LIMIT } from '@yt-agent/constants';
import { Type } from 'typebox';
import { extname } from 'node:path';
import { sandboxCwd, type PublishFile, type TurnSandbox } from './fc.js';

import outputScript from './output.py';
import { retryTransfer } from './retry.js';
import { sheetReport } from './report.js';

const extensions = 'csv tsv xlsx docx pptx pdf txt md json png jpg jpeg webp zip'.split(' ');
const { count, bytes } = ATTACHMENT_LIMIT;

/** 只有明确交付的成品才离开沙箱。Pi 串行调用，避免读取尚在写入的文件和并发占用配额。 */
export function publishTool(turn: TurnSandbox, publish: PublishFile) {
  const names = new Set<string>();
  let total = 0;
  return defineTool({
    name: 'publish_file',
    label: '生成下载文件',
    description: `把 ${sandboxCwd} 下已生成的文件附到当前回复。支持 ${extensions.join('、')}。每轮最多 ${count} 个，合计 ${bytes / 1024 / 1024} MB。`,
    parameters: Type.Object({ name: Type.String({ description: '仅文件名，含扩展名，例如 运输成本.csv' }) }),
    executionMode: 'sequential',
    async execute(_id, { name }, signal) {
      if (
        name !== name.trim() ||
        name.startsWith('.') ||
        /[\\/:*?"<>|\p{Cc}\p{Cf}\p{Cs}]/u.test(name) ||
        Buffer.byteLength(name) > 255 ||
        !extensions.includes(extname(name).slice(1).toLowerCase())
      ) {
        throw new Error('请使用允许的文件名和扩展名，不要包含路径');
      }
      if (names.has(name)) throw new Error('该文件名已交付，请勿重复提交');
      if (names.size >= count) throw new Error('本轮交付文件数量已达上限');

      const { files, commands } = await turn.get(signal);
      const path = `${sandboxCwd}/${name}`;
      const timeout = AbortSignal.timeout(60_000);
      const options = { signal: signal ? AbortSignal.any([timeout, signal]) : timeout };
      let info = await retryTransfer(() => files.getInfo(path, options), options.signal).catch(() => {
        signal?.throwIfAborted();
        throw new Error(`找不到沙箱文件，请确认已生成并保存在 ${sandboxCwd} 下`);
      });
      const sheet = turn.searched && /\.(xlsx|csv|tsv)$/i.test(name);
      const pdf = /\.pdf$/i.test(name) && info.size > 500_000;
      let receipt = '';
      if ((sheet || pdf) && info.type === 'file' && !info.symlinkTarget && info.size <= bytes) {
        const command =
          'python3 -P - ' + Buffer.from(path).toString('base64') + " <<'YT_OUTPUT'\n" + outputScript + '\nYT_OUTPUT';
        try {
          const result = await commands.run(command, { ...options, timeoutMs: 20_000 });
          if (sheet) receipt = result.stdout;
        } catch {
          signal?.throwIfAborted();
          if (sheet) throw new Error('无法读取成品表格，请确认文件格式和内容正确');
          // PDF 压缩可选，仅在沙箱内验证通过后原子替换。
        }
        if (pdf)
          info = await retryTransfer(() => files.getInfo(path, options), options.signal).catch(() => {
            throw new Error('无法重新确认 PDF 大小');
          });
      }
      if (info.type !== 'file' || info.symlinkTarget || !Number.isSafeInteger(info.size) || info.size <= 0) {
        throw new Error('只能交付非空的普通文件');
      }
      if (total + info.size > bytes) throw new Error('本轮交付文件合计超过大小限制，请压缩或拆分');

      // 按预检大小分配一次，文件在读取期间增长也不能突破上限。
      const data = Buffer.alloc(info.size);
      const deliveryError = () => {
        signal?.throwIfAborted();
        // SDK 异常可能包含签名、内部路径等信息。
        throw new Error('文件交付失败，未生成下载卡片，请确认文件已写完或稍后重试');
      };
      await retryTransfer(async () => {
        let offset = 0;
        const stream = await files.read(path, { ...options, format: 'stream' });
        for await (const chunk of stream) {
          data.set(chunk, offset);
          offset += chunk.length;
        }
        if (offset !== info.size) throw new Error('文件大小发生变化');
        signal?.throwIfAborted();
      }, options.signal).catch(deliveryError);
      const report = sheet
        ? await sheetReport(name, data, receipt, turn.searchUrls, turn.verifier, options.signal)
        : undefined;
      options.signal.throwIfAborted();
      await publish(name, data).catch(deliveryError);
      if (report) turn.reports.push(report);
      names.add(name);
      total += data.length;
      return {
        content: [{ type: 'text', text: '文件已交付，回复下方会自动显示下载卡片。' }],
        details: { name, size: data.length },
      };
    },
  });
}
