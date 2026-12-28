import {
  createBashToolDefinition,
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type BashOperations,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { CommandExitError, FileNotFoundError, TimeoutError } from 'e2b';
import { homedir } from 'node:os';
import { Type, type TSchema } from 'typebox';
import { skillRoot } from '../skills.js';
import { historyTool } from './history.js';
import { retryTransfer } from './retry.js';
import { publishTool } from './publish.js';
import { sandboxCwd as cwd, type TurnSandbox } from './fc.js';

/** 工具只读写沙箱里的小型文本文件。大文件交给沙箱内的程序处理。 */
function fileOperations(turn: TurnSandbox, signal?: AbortSignal) {
  const { skills } = turn;
  // Pi 把 ~ 展开为宿主机的 home，传给 SDK 之前映射回远端用户目录。
  const home = homedir();
  const remote = (path: string) =>
    path === home || path.startsWith(home + '/') ? cwd + path.slice(home.length) : path;
  const writable = (path: string) => {
    if (skills && remote(path).startsWith(skillRoot)) throw new ToolError('技能文件只读');
    return turn.get(signal);
  };
  const safe = async <T>(request: () => Promise<T>) => {
    try {
      return await request();
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ToolError) throw error;
      if (error instanceof FileNotFoundError) throw new ToolError('沙箱文件不存在');
      throw new ToolError('沙箱文件操作失败');
    }
  };
  const options = signal ? { signal } : {};
  return {
    async access(path: string) {
      if (skills && remote(path).startsWith(skillRoot)) return;
      const sandbox = await turn.get(signal);
      if (!(await safe(() => retryTransfer(() => sandbox.files.exists(remote(path), options), signal)))) {
        throw Object.assign(new Error('文件不存在'), { code: 'ENOENT' });
      }
    },
    async readFile(path: string) {
      if (skills && remote(path).startsWith(skillRoot)) return skills.read(remote(path));
      const sandbox = await turn.get(signal);
      return safe(() =>
        retryTransfer(async () => {
          const data = await sandbox.files.read(remote(path), { ...options, format: 'stream' });
          const chunks: Uint8Array[] = [];
          let size = 0;
          for await (const chunk of data) {
            size += chunk.length;
            if (size > 1024 * 1024 || chunk.includes(0))
              throw new ToolError('请使用 bash 在沙箱内处理大文件或二进制文件');
            chunks.push(chunk);
          }
          return Buffer.concat(chunks);
        }, signal),
      );
    },
    async mkdir(path: string) {
      const sandbox = await writable(path);
      await safe(() => sandbox.files.makeDir(remote(path), options));
    },
    async writeFile(path: string, content: string) {
      const sandbox = await writable(path);
      await safe(() => sandbox.files.write(remote(path), content, options));
    },
  };
}

class ToolError extends Error {}

function bashOperations(turn: TurnSandbox): BashOperations {
  return {
    async exec(command, cwd, { onData, signal, timeout }) {
      const seconds = Math.min(timeout ?? 60, 120);
      if (seconds <= 0) throw new ToolError('超时时间须大于零');
      const sandbox = await turn.get(signal);
      if (turn.skills) await turn.skills.sync(sandbox, signal);
      signal?.throwIfAborted();
      const deadline = AbortSignal.timeout(Math.ceil(seconds * 1000));
      const overflow = new AbortController();
      const combined = AbortSignal.any([deadline, overflow.signal, ...(signal ? [signal] : [])]);
      // Pi 超限后会在宿主机保存完整输出，先在 SDK 流回调处终止，避免落盘和无限缓冲。
      let bytes = 0;
      let lines = 1;
      function output(text: string) {
        bytes += Buffer.byteLength(text);
        lines += text.split('\n').length - 1;
        if (bytes > DEFAULT_MAX_BYTES || lines > DEFAULT_MAX_LINES) overflow.abort();
        else onData(Buffer.from(text));
      }

      try {
        const { exitCode } = await sandbox.commands.run(command, {
          cwd,
          signal: combined,
          timeoutMs: seconds * 1000,
          onStdout: output,
          onStderr: output,
        });
        combined.throwIfAborted();
        return { exitCode };
      } catch (error) {
        if (!combined.aborted && error instanceof CommandExitError) return { exitCode: error.exitCode };
        // 断开命令流不保证远端进程及子进程已退出。
        await turn.close();
        if (overflow.signal.aborted) throw new ToolError('输出超过限制，已关闭本轮沙箱');
        if (deadline.aborted || error instanceof TimeoutError) throw new ToolError('命令执行超时，已关闭本轮沙箱');
        signal?.throwIfAborted();
        throw new ToolError('云沙箱命令执行失败');
      }
    },
  };
}

function officeTool(turn: TurnSandbox) {
  return defineTool({
    name: 'prepare_office',
    label: '准备办公环境',
    description:
      '仅在需要处理 Excel、Word、PPT、PDF 或绘制中文图表时，在执行 Python 前调用一次。普通计算、CSV 和 TSV 无需调用。',
    parameters: Type.Object({}),
    executionMode: 'sequential',
    async execute(_id, _args, signal) {
      const sandbox = await turn.get(signal);
      await turn.installOffice(sandbox, signal);
      return { content: [{ type: 'text', text: '办公依赖和中文字体已就绪。' }], details: {} };
    },
  });
}

// 只透出 Pi 的参数校验、文本编辑和命令退出信息，隔离 SDK 错误中的请求细节。
export function sandboxTools(turn: TurnSandbox): ToolDefinition[] {
  function remote<P extends TSchema, D, S>(
    label: string,
    create: (signal?: AbortSignal) => ToolDefinition<P, D, S>,
    description?: string,
  ) {
    const definition = create();
    // Pi 的终端编辑预览会读取本机文件。服务端只保留参数处理和远程执行。
    delete definition.renderCall;
    return defineTool<P, D, S>({
      ...definition,
      description: description ?? definition.description,
      label,
      async execute(id, args, signal, update, ctx) {
        const context = Object.create(ctx ?? null, { cwd: { value: cwd } });
        return create(signal).execute(id, args, signal, update, context);
      },
    });
  }

  return [
    ...(turn.officeOnDemand ? [officeTool(turn)] : []),
    ...(turn.history.length ? [historyTool(turn, turn.history)] : []),
    ...(turn.publish ? [publishTool(turn, turn.publish)] : []),
    remote(
      '执行代码',
      () => createBashToolDefinition(cwd, { operations: bashOperations(turn), exposeSessionEnvironment: false }),
      `在云沙箱执行 bash，可调用 python3。默认超时 60 秒，最长 120 秒。超时或输出超过 ${DEFAULT_MAX_LINES} 行或 ${DEFAULT_MAX_BYTES / 1024} KiB 会关闭本轮沙箱。`,
    ),
    remote(
      '读取文件',
      (signal) => createReadToolDefinition(cwd, { operations: fileOperations(turn, signal) }),
      `读取${turn.skills ? '技能说明或' : ''}沙箱内不超过 1 MiB 的文本文件，可用 offset 和 limit 分段。`,
    ),
    remote('写入文件', (signal) => createWriteToolDefinition(cwd, { operations: fileOperations(turn, signal) })),
    remote('编辑文件', (signal) => createEditToolDefinition(cwd, { operations: fileOperations(turn, signal) })),
  ];
}
