import { BadRequestException } from '@nestjs/common';
import { ATTACHMENT_LIMIT, ATTACHMENT_TYPES, attachmentSizeError } from '@yt-agent/constants';
import { isUtf8 } from 'node:buffer';
import { extname } from 'node:path';

// 根据 ZIP 中央目录区分 Office 类型，不在 API 解压用户文档。
const officeParts = new Map([
  [ATTACHMENT_TYPES['.xlsx'], 'xl/workbook.xml'],
  [ATTACHMENT_TYPES['.docx'], 'word/document.xml'],
  [ATTACHMENT_TYPES['.pptx'], 'ppt/presentation.xml'],
]);

export function isOffice(type: string) {
  return officeParts.has(type);
}

export function matchesType(bytes: Buffer, type: string, size = bytes.length) {
  const part = officeParts.get(type);
  if (part) {
    // 只匹配中央目录记录中的完整文件名，不接受改后缀的普通 ZIP。
    const end = bytes.lastIndexOf('PK\x05\x06');
    if (end < 0 || end + 22 > bytes.length) return false;
    const start = bytes.lastIndexOf(part, end) - 46;
    return (
      start >= Math.max(0, end - bytes.readUInt32LE(end + 12)) &&
      bytes.readUInt32LE(start) === 0x02014b50 &&
      bytes.readUInt16LE(start + 28) === part.length
    );
  }
  switch (type) {
    case 'application/pdf':
      return bytes.subarray(0, 5).toString('latin1') === '%PDF-';
    case 'text/csv':
    case 'text/tab-separated-values':
      if (bytes.includes(0) || bytes.toString('latin1', 0, 5) === '%PDF-') return false;
      try {
        // 大表只取前缀，允许采样边界落在多字节字符中间。
        new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: bytes.length < size });
        return true;
      } catch {
        return false;
      }
    case 'image/png':
      return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    case 'image/jpeg':
      return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
    case 'image/webp':
      return bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
    case 'text/plain':
      return isUtf8(bytes) && !bytes.includes(0);
    default:
      return false;
  }
}

/** 申请上传和最终绑定都按实际的整批元数据校验，防止拆批绕过限额。 */
export function parseAttachments(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > ATTACHMENT_LIMIT.count) {
    throw new BadRequestException(`每条消息可添加 1 至 ${ATTACHMENT_LIMIT.count} 个附件`);
  }
  let total = 0;
  let text = 0;
  return input.map((item) => {
    const { name, size } = item ?? {};
    if (
      typeof name !== 'string' ||
      name.length > 255 ||
      /[\\/\p{Cc}]/u.test(name) ||
      !Number.isSafeInteger(size) ||
      size <= 0
    ) {
      throw new BadRequestException('附件格式错误或文件为空');
    }
    const mime_type = ATTACHMENT_TYPES[extname(name).toLowerCase()];
    if (!mime_type) throw new BadRequestException('不支持的附件类型');
    total += size;
    if (mime_type === 'text/plain') text += size;
    const error = attachmentSizeError(total, text);
    if (error) throw new BadRequestException(error);
    return { name, mime_type, size };
  });
}

export function attachmentIds(input: unknown = []): string[] {
  if (
    !Array.isArray(input) ||
    input.length > ATTACHMENT_LIMIT.count ||
    new Set(input).size !== input.length ||
    input.some((id) => typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
  ) {
    throw new BadRequestException('附件 ID 无效，请刷新后重新添加');
  }
  return input;
}
