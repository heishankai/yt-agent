exports.API_PREFIX = '/yt-agent/api';

const KB = 1024;
const MB = 1024 * KB;
const limits = { count: 8, bytes: 50 * MB, textBytes: 128 * KB };
exports.ATTACHMENT_LIMIT = limits;

exports.attachmentSizeError = (total, text) => {
  if (text > limits.textBytes) return `文本附件合计不能超过 ${limits.textBytes / KB} KB，请截取需要分析的内容`;
  if (total > limits.bytes) return `附件合计不能超过 ${limits.bytes / MB} MB，请压缩图片或分批发送`;
};

exports.ATTACHMENT_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain',
  '.csv': 'text/plain',
  '.md': 'text/plain',
  '.json': 'text/plain',
  '.log': 'text/plain',
};
