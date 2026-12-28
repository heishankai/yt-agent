import { retryTransfer } from './retry.js';
import { openAsBlob } from 'node:fs';
import { extname } from 'node:path';
import type { Sandbox } from 'e2b';

export const sandboxCwd = '/home/user';

export interface InputFile {
  name: string;
  mime_type: string;
  data: Buffer | (() => Promise<Buffer>);
}

export function readData(file: Pick<InputFile, 'data'>) {
  return typeof file.data === 'function' ? file.data() : file.data;
}

/** 原文件名仅作展示，不参与路径拼接。即使同名文件也能独立处理。 */
export function inputPath(name: string, index: number) {
  const ext = extname(name).toLowerCase();
  if (!/^\.[a-z0-9]{1,10}$/.test(ext)) throw new Error('附件扩展名无效');
  return `${sandboxCwd}/inputs/${index + 1}${ext}`;
}

/** 路径只取自 inputPath、内置技能清单或固定依赖包路径。分块限制单次请求体和并发内存。 */
export async function writeFile(box: Sandbox, path: string, data: Blob | Buffer, signal?: AbortSignal) {
  const size = Buffer.isBuffer(data) ? data.length : data.size;
  const chunk = 8 * 1024 * 1024;
  const parts = Array.from({ length: Math.ceil(size / chunk) }, (_, i) => (size <= chunk ? path : path + '.part' + i));
  if (!parts.length) throw new Error('不能导入空文件');
  const write = async (index: number) => {
    signal?.throwIfAborted();
    const part = data.slice(index * chunk, (index + 1) * chunk);
    const bytes = Buffer.isBuffer(part) ? Uint8Array.from(part).buffer : await part.arrayBuffer();
    await retryTransfer(
      () => box.files.write(parts[index]!, bytes, { requestTimeoutMs: 90_000, ...(signal && { signal }) }),
      signal,
    );
  };
  for (let i = 0; i < parts.length; i += 3) {
    await Promise.all(parts.slice(i, i + 3).map((_, j) => write(i + j)));
  }
  if (parts.length > 1) {
    const paths = parts.join(' ');
    await box.commands.run(`cat ${paths} > ${path} && rm ${paths}`, { timeoutMs: 30_000, ...(signal && { signal }) });
  }
}

/** 开发环境从受信任的本地包补齐依赖，已预装依赖的镜像无需这一步。 */
export async function prepareOffice(box: Sandbox, bundle: string, signal?: AbortSignal) {
  const path = '/tmp/yt-office.tar.gz';
  await writeFile(box, path, await openAsBlob(bundle), signal);
  await box.commands.run(`tar -xzf ${path} -C ${sandboxCwd} && rm ${path}`, {
    timeoutMs: 30_000,
    ...(signal && { signal }),
  });
}

export async function importInputs(box: Sandbox, files: InputFile[], signal?: AbortSignal) {
  // 逐个读写，避免多个大文件同时常驻 Worker 内存。
  for (const [index, file] of files.entries()) {
    signal?.throwIfAborted();
    const path = inputPath(file.name, index);
    await writeFile(box, path, await readData(file), signal);
  }
}
