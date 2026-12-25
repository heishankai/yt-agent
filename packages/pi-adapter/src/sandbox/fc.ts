import type { sandboxConfig } from '@yt-agent/config';
import { Sandbox } from 'e2b';

export const sandboxCwd = '/home/user';
export type PublishFile = (name: string, content: Buffer) => Promise<void>;

const lifetime = 300_000;
const requestTimeoutMs = 15_000;

export interface SandboxOptions {
  publish?: PublishFile;
  config: NonNullable<ReturnType<typeof sandboxConfig>>;
  acquire: (ttl_ms: number) => Promise<(() => Promise<void>) | undefined>;
}

/** 每轮最多一个实例。首批并行工具共享创建请求，关闭时也等待在途创建，避免泄漏。 */
export class TurnSandbox {
  private opening?: Promise<Sandbox>;
  private closing?: Promise<void>;
  private release?: () => Promise<void>;

  constructor(private readonly options: SandboxOptions) {}

  get publish() {
    return this.options.publish;
  }

  async get(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.closing) throw new Error('本轮云沙箱已关闭');
    const sandbox = await (this.opening ??= this.open());
    signal?.throwIfAborted();
    if (this.closing) throw new Error('本轮云沙箱已关闭');
    return sandbox;
  }

  private async open() {
    const { config, acquire } = this.options;
    const release = await acquire(lifetime + requestTimeoutMs * 2).catch(() => {
      throw new Error('无法申请云沙箱名额，请稍后重试');
    });
    if (!release) throw new Error('云沙箱繁忙，请稍后重试');
    this.release = release;
    if (this.closing) throw new Error('本轮云沙箱已关闭');

    // 不传 Worker 的环境、文件或凭证。创建请求不随工具中断，取得实例 ID 后才能主动销毁。
    return Sandbox.create(config.template, {
      apiKey: config.api_key,
      validateApiKey: false, // FC 密钥不使用 E2B 公有云的格式
      domain: config.domain,
      apiUrl: `https://api.${config.domain}`,
      debug: false,
      secure: true,
      allowInternetAccess: false,
      network: { allowPublicTraffic: false },
      timeoutMs: lifetime,
      requestTimeoutMs,
    }).catch(() => {
      throw new Error('FC 云沙箱创建失败，请检查地域、模板、密钥和配额');
    });
  }

  close() {
    return (this.closing ??= this.dispose());
  }

  private async dispose() {
    const sandbox = await this.opening?.catch(() => undefined);
    try {
      await sandbox?.kill({ requestTimeoutMs: 5000 });
      await this.release?.();
    } catch {
      // 销毁未确认时保留名额至自动过期，清理失败不能导致已完成的模型请求重放。
      console.warn('云沙箱或并发名额释放失败，等待自动回收');
    }
  }
}
