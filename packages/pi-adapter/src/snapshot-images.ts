import { buildContextEntries, resizeImage, type SessionEntry } from '@earendil-works/pi-coding-agent';
import type { PiSessionSnapshot } from './session.js';
import { readData, type InputFile } from './sandbox/inputs.js';

type ImageFile = Pick<InputFile, 'mime_type' | 'data'>;

function images(entry: SessionEntry) {
  if (entry.type !== 'message' || entry.message.role !== 'user' || !Array.isArray(entry.message.content)) return [];
  return entry.message.content.filter((part) => part.type === 'image');
}

/** 只处理即将持久化的用户节点。引用按原消息附件顺序定位，不在快照里保存 URL 或对象路径。 */
export async function referenceImages(entry: SessionEntry, files: ImageFile[]) {
  const parts = images(entry);
  const positions = files.flatMap((file, index) => (file.mime_type.startsWith('image/') ? [index] : []));
  // Pi 可能跳过无法解码的图片。此时按处理后的内容匹配，不能直接套用序号。
  const skipped = parts.length !== positions.length;
  for (const part of parts) {
    if (part.data.startsWith('attachment:')) continue;
    let index = positions.shift();
    while (skipped && index !== undefined) {
      const file = files[index]!;
      const data = await readData(file);
      if (data.toString('base64') === part.data || (await resizeImage(data, file.mime_type))?.data === part.data) break;
      index = positions.shift();
    }
    if (index === undefined) throw new Error('无法关联 Pi 图片与原附件');
    part.data = `attachment:${index}`;
  }
}

/** 复用 Pi 对分支和压缩边界的判断，只有仍在上下文里的图片才需要读取。 */
export async function restoreImages(
  snapshot: PiSessionSnapshot,
  load: (entryId: string, position: number) => Promise<ImageFile>,
) {
  for (const entry of buildContextEntries(snapshot.entries, snapshot.leaf_entry_id)) {
    for (const part of images(entry)) {
      if (!part.data.startsWith('attachment:')) continue;
      const file = await load(entry.id, Number(part.data.slice('attachment:'.length)));
      const image = await resizeImage(await readData(file), file.mime_type);
      if (!image) throw new Error('历史图片处理失败');
      part.data = image.data;
      part.mimeType = image.mimeType;
    }
  }
}
