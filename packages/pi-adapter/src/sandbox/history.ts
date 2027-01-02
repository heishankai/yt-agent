import { defineTool } from '@earendil-works/pi-coding-agent';
import { ATTACHMENT_LIMIT } from '@yt-agent/constants';
import { Type } from 'typebox';
import type { TurnSandbox } from './fc.js';
import { inputPath, writeFile } from './inputs.js';

export interface HistoryFile {
  selected?: boolean;
  name: string;
  size: number;
  role: 'assistant' | 'user';
  load: (signal?: AbortSignal) => Promise<Buffer>;
}

/** 编号只在当前会话清单内有效，文件名和对象键不参与沙箱路径构造。 */
export function historyTool(turn: TurnSandbox) {
  const files = turn.history;
  const imported = new Set<number>();
  let bytes = 0;
  return defineTool({
    name: 'import_history_file',
    label: '读取历史附件',
    description:
      '按本轮历史附件编号导入，使用返回的副本路径。按名称、版本和格式匹配，“刚才的”取最近匹配项，“原件”优先用户上传。无法确定时先询问。',
    parameters: Type.Object({ file_number: Type.Integer({ minimum: 1 }) }),
    executionMode: 'sequential',
    async execute(_id, { file_number }, signal) {
      signal?.throwIfAborted();
      const file = files[file_number - 1];
      if (!file) throw new Error('该附件不在当前会话的文件清单中');
      const path = inputPath(file.name, file_number - 1).replace('/inputs/', '/history/');
      if (!imported.has(file_number)) {
        if (imported.size >= ATTACHMENT_LIMIT.count || bytes + file.size > ATTACHMENT_LIMIT.bytes) {
          throw new Error('本轮历史附件超过数量或大小限制，请分批处理');
        }
        const box = await turn.get(signal);
        try {
          const data = await file.load(signal);
          signal?.throwIfAborted();
          if (!data.length || file.size !== data.length) throw new Error('附件大小不符');
          await writeFile(box, path, data, signal);
        } catch {
          signal?.throwIfAborted();
          throw new Error('无法读取这份历史附件，请确认原文件仍可用');
        }
        imported.add(file_number);
        bytes += file.size;
      }
      return {
        content: [{ type: 'text', text: '本轮副本已就绪，修改后另存新文件并交付。路径为 ' + path }],
        details: { file_number },
      };
    },
  });
}
