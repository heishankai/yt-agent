import type { ToolProgress } from '@yt-agent/types';
import type { sandboxConfig } from '@yt-agent/config';
import { createTurnSkills } from '../skills.js';
import type { HistoryFile } from './history.js';
import { Sandbox } from 'e2b';

import { importInputs, prepareOffice, type InputFile } from './inputs.js';
export { sandboxCwd } from './inputs.js';
export type PublishFile = (name: string, content: Buffer) => Promise<void>;

const lifetime = 300_000;
const requestTimeoutMs = 15_000;

export interface SandboxOptions {
  publish?: PublishFile;
  history?: HistoryFile[];
  config: NonNullable<ReturnType<typeof sandboxConfig>>;
}

/** 每轮最多一个实例。首批并行工具共享创建请求，关闭时也等待在途创建，避免泄漏。 */
export class TurnSandbox {
  // 仅在本轮共享，下一条用户消息可重新检索。
  searched = false;
  readonly skills;
  readonly reports: string[] = [];
  private opening?: Promise<Sandbox>;
  private ready?: Promise<Sandbox>;
  private office?: Promise<void>;
  private closing?: Promise<void>;

  constructor(
    private readonly options: SandboxOptions,
    private readonly inputs: InputFile[] = [],
    private readonly onTool?: (tool: ToolProgress) => void,
  ) {
    this.skills = createTurnSkills(options.config.skills_dir);
  }

  get history() {
    return this.options.history ?? [];
  }

  get closed() {
    return !!this.closing;
  }

  get publish() {
    return this.options.publish;
  }

  // 有 Office 或 PDF 附件时自动准备，其他任务按需加载，避免每轮都传依赖包。
  get officeOnDemand() {
    return (
      !!this.options.config.office_bundle && !this.inputs.some((file) => file.mime_type.startsWith('application/'))
    );
  }

  async get(signal?: AbortSignal) {
    this.checkOpen(signal);
    const sandbox = await (this.ready ??= this.prepare(signal));
    this.checkOpen(signal);
    return sandbox;
  }

  private checkOpen(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.closing) throw new Error('本轮云沙箱已关闭');
  }

  private async step<T>(tool_call_id: string, label: string, run: () => Promise<T>) {
    const step = { tool_call_id, label };
    this.onTool?.({ ...step, status: 'running' });
    try {
      const result = await run();
      if (!this.closed) this.onTool?.({ ...step, status: 'completed' });
      return result;
    } catch (error) {
      if (!this.closed) this.onTool?.({ ...step, status: 'failed' });
      throw error;
    }
  }

  private async prepare(signal?: AbortSignal) {
    // 先登记创建请求再调用 SDK，确保创建期间同步触发取消也能等到实例并销毁。
    this.opening = Promise.resolve().then(() => {
      this.checkOpen(signal);
      return this.step('fc:start', '启动云沙箱', () => this.open());
    });
    const sandbox = await this.opening;
    this.checkOpen(signal);
    if (this.inputs.length) {
      await this.step('fc:inputs', '导入附件', () => importInputs(sandbox, this.inputs, signal)).catch(() => {
        signal?.throwIfAborted();
        throw new Error('无法将本轮附件导入沙箱，请重新发送');
      });
    }
    if (!this.officeOnDemand) await this.installOffice(sandbox, signal);
    return sandbox;
  }

  installOffice(sandbox: Sandbox, signal?: AbortSignal) {
    const { office_bundle } = this.options.config;
    if (!office_bundle) return;
    return (this.office ??= prepareOffice(sandbox, office_bundle, signal).catch(() => {
      signal?.throwIfAborted();
      throw new Error('沙箱办公环境初始化失败，请检查依赖包');
    }));
  }

  private async open() {
    const { config } = this.options;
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
    } catch {
      // 清理失败不能导致已完成的模型请求重放。
      console.warn('云沙箱销毁失败，等待自动回收');
    }
  }
}
