import type { Readable } from 'node:stream';
import OSS from 'ali-oss';
import { createHash } from 'node:crypto';

/** API 和 Worker 共用私有对象客户端。路径由服务端生成，拒绝操作其他工程和环境。 */
export class ObjectStorage {
  private client?: OSS;
  private readonly prefix = process.env.OSS_PREFIX;

  private get oss() {
    const {
      OSS_REGION: region,
      OSS_BUCKET: bucket,
      OSS_ACCESS_KEY_ID: accessKeyId,
      OSS_ACCESS_KEY_SECRET: accessKeySecret,
    } = process.env;
    if (!region || !bucket || !accessKeyId || !accessKeySecret || !/^yt-agent\/[\w-]+$/.test(this.prefix ?? '')) {
      throw new Error('未配置有效的 Agent OSS 存储');
    }
    return (this.client ??= new OSS({
      region,
      bucket,
      accessKeyId,
      accessKeySecret,
      secure: true,
      authorizationV4: true,
      timeout: 120000,
    }));
  }

  key(tenant: string, session: string, id: string) {
    const scope = createHash('sha256').update(tenant).digest('hex').slice(0, 32);
    return `${this.prefix}/attachments/${scope}/${session}/${id}`;
  }

  private checked(key: string) {
    if (!key.startsWith(this.prefix + '/attachments/') || !/^[\w/-]+$/.test(key)) throw new Error('附件路径无效');
    return key;
  }

  /** 浏览器自动设置 Content-Length，将大小也纳入签名，禁止重用链接覆盖已绑定内容。 */
  async upload(key: string, size: number, mime: string) {
    const headers = { 'Content-Type': mime, 'x-oss-object-acl': 'private', 'x-oss-forbid-overwrite': 'true' };
    const url = await this.oss.signatureUrlV4(
      'PUT',
      600,
      { headers: { ...headers, 'Content-Length': String(size) } },
      this.checked(key),
      ['content-length'],
    );
    return { url, headers };
  }

  async stream(key: string): Promise<Readable> {
    const { stream } = await this.oss.getStream(this.checked(key));
    if (!stream) throw new Error('无法读取附件');
    return stream;
  }

  accessUrl(key: string) {
    return this.oss.signatureUrlV4(
      'GET',
      300,
      { queries: { 'response-cache-control': 'private, no-store' } },
      this.checked(key),
    );
  }

  async get(key: string, limit?: number): Promise<Buffer> {
    const response = await this.oss.get(this.checked(key), limit ? { headers: { Range: `bytes=0-${limit - 1}` } } : {});
    return response.content;
  }

  async tail(key: string, length: number) {
    const response = await this.oss.get(this.checked(key), { headers: { Range: `bytes=-${length}` } });
    return response.content as Buffer;
  }

  async size(key: string) {
    const { res } = await this.oss.head(this.checked(key));
    return Number((res.headers as Record<string, string>)['content-length']);
  }

  async put(key: string, content: Buffer, mime: string, downloadName?: string) {
    const encoded =
      downloadName && encodeURIComponent(downloadName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
    await this.oss.put(this.checked(key), content, {
      mime,
      headers: {
        'x-oss-object-acl': 'private',
        'x-oss-forbid-overwrite': 'true',
        ...(encoded && { 'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encoded}` }),
      },
    });
  }

  async remove(key: string) {
    await this.oss.delete(this.checked(key), { timeout: 10000 });
  }
}
