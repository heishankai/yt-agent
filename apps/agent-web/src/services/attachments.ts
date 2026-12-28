import { request } from '@umijs/max';
import type { UploadFile } from 'antd';
import { ATTACHMENT_LIMIT, ATTACHMENT_TYPES, API_PREFIX, attachmentSizeError } from '@yt-agent/constants';
import type { ApiResponse, AttachmentUpload, MessageAttachment } from '@yt-agent/types';

const mimeType = (name: string) => ATTACHMENT_TYPES[name.slice(name.lastIndexOf('.')).toLowerCase()];
const extensions = Object.keys(ATTACHMENT_TYPES);
export const acceptedFiles = extensions.join(',');
export const supportedFiles = `支持 ${extensions.map((ext) => ext.slice(1).toUpperCase()).join('、')}`;

export function attachmentError(files: UploadFile[]) {
  if (files.length > ATTACHMENT_LIMIT.count) return `每条消息最多添加 ${ATTACHMENT_LIMIT.count} 个附件`;
  let total = 0;
  let text = 0;
  for (const file of files) {
    const type = mimeType(file.name);
    if (!type) return supportedFiles;
    if (!file.size) return '不能添加空文件';
    total += file.size;
    if (type === 'text/plain') text += file.size;
  }
  return attachmentSizeError(total, text);
}

/** 选择时文件只在本地，提交时才申请逐个对象的 PUT 签名。 */
export async function uploadAttachments(session_id: string, files: UploadFile[], signal: AbortSignal) {
  const { data } = await request<ApiResponse<AttachmentUpload[]>>(`${API_PREFIX}/sessions/${session_id}/attachments`, {
    method: 'POST',
    signal,
    skipErrorHandler: true,
    data: { files: files.map(({ name, size }) => ({ name, size })) },
  });
  if (!data || data.length !== files.length) throw new Error('获取上传授权失败');
  return Promise.all(
    data.map(async ({ id, url, headers }, index) => {
      const file = files[index]!;
      if (!file.originFileObj) throw new Error(`无法读取 ${file.name}，请重新选择`);
      const res = await fetch(url, {
        method: 'PUT',
        body: file.originFileObj,
        headers,
        signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!res.ok) throw new Error(`${file.name} 上传失败，请重试`);
      return id;
    }),
  );
}

export function attachmentCards(files: MessageAttachment[] | UploadFile[], session_id?: string, message_id?: string) {
  return files.map((file, index) => {
    const card = { id: 'mime_type' in file ? file.id : undefined, key: index, name: file.name, byte: file.size };
    if ('mime_type' in file) {
      return { ...card, src: `${API_PREFIX}/sessions/${session_id}/messages/${message_id}/attachments/${index}` };
    }
    return { ...card, src: mimeType(file.name)?.startsWith('image/') ? file.originFileObj : undefined };
  });
}
