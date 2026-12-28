import type { ImageContent } from '@earendil-works/pi-ai';
import { buildContextEntries, resizeImage, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { readData, type InputFile } from './sandbox/inputs.js';
import type { PiSessionSnapshot } from './session.js';

type ImageFile = Pick<InputFile, 'mime_type' | 'data'>;
const attachmentPrefix = 'attachment:';

function attachmentPosition(data: string) {
  if (!data.startsWith(attachmentPrefix)) return;
  const position = Number(data.slice(attachmentPrefix.length));
  if (!Number.isSafeInteger(position) || position < 0 || attachmentPrefix + position !== data) {
    throw new Error('历史图片引用无效');
  }
  return position;
}

function userImages(entry: SessionEntry) {
  if (entry.type !== 'message' || entry.message.role !== 'user') return [];
  const { content } = entry.message;
  return Array.isArray(content) ? content.filter((part) => part.type === 'image') : [];
}

async function matchesImage(file: ImageFile, data: string) {
  const bytes = await readData(file);
  return bytes.toString('base64') === data || (await resizeImage(bytes, file.mime_type))?.data === data;
}

/** 按原附件位置保存引用。只有 Pi 跳过图片时才需要读取文件、比对内容。 */
export async function referenceImages(entry: SessionEntry, files: ImageFile[]) {
  const parts = userImages(entry);
  if (!parts.length) return;

  const images = Array.from(files.entries()).filter(([, file]) => file.mime_type.startsWith('image/'));
  const skipped = parts.length < images.length;
  const matches: [ImageContent, number][] = [];

  for (const [position, file] of images) {
    const part = parts[matches.length];
    if (!part) break;
    const existing = attachmentPosition(part.data);
    const matchesFile =
      existing !== undefined ? existing === position : !skipped || (await matchesImage(file, part.data));
    if (matchesFile) matches.push([part, position]);
  }

  if (matches.length !== parts.length) throw new Error('无法关联 Pi 图片与原附件');
  for (const [part, position] of matches) part.data = attachmentPrefix + position;
}

/** 由 Pi 选择压缩后仍在当前分支上下文中的消息。 */
export async function restoreImages(
  snapshot: PiSessionSnapshot,
  load: (entryId: string, position: number) => Promise<ImageFile>,
) {
  const entries = buildContextEntries(snapshot.entries, snapshot.leaf_entry_id);
  for (const entry of entries) {
    for (const part of userImages(entry)) {
      const position = attachmentPosition(part.data);
      if (position === undefined) continue;
      const file = await load(entry.id, position);
      const image = await resizeImage(await readData(file), file.mime_type);
      if (!image) throw new Error('历史图片处理失败');
      part.data = image.data;
      part.mimeType = image.mimeType;
    }
  }
}
