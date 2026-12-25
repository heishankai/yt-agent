import { BadRequestException } from '@nestjs/common';
import { ATTACHMENT_LIMIT, ATTACHMENT_TYPES, attachmentSizeError } from '@yt-agent/constants';
import { isUtf8 } from 'node:buffer';
import { extname } from 'node:path';

export function matchesType(bytes: Buffer, type: string) {
  switch (type) {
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
