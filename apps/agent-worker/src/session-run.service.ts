import { randomUUID } from 'node:crypto';
import { MEMORY_LIMIT } from '@yt-agent/constants';
import { ObjectStorage } from '@yt-agent/storage';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { sandboxConfig, workerConfig, type ModelProvider } from '@yt-agent/config';
import { saveMemory, type AgentMemory, AgentMessage, bindAttachments, stageAttachments } from '@yt-agent/database';
import type { ReplyUpdate } from '@yt-agent/queue';
import type { PiSessionSnapshot, runPromptWithSession } from '@yt-agent/pi-adapter' with {
  'resolution-mode': 'import',
};
import { DataSource, type EntityManager, IsNull } from 'typeorm';

import { ChatCapacityBusy, ChatLease } from './chat-lease';
import { trackExecution } from './execution';
import { rethrowPreparationError, retrySave } from './database-retry';

/**
 * 沿用 Pi 适配器的返回类型，避免在 Worker 重复定义节点字段。
 */
type PromptResult = Awaited<ReturnType<typeof runPromptWithSession>>;

/**
 * 本轮对话在业务数据库中的标识。
 */
interface TurnIds {
  // 续聊时读取上下文的会话 ID。
  session_id: string;
  // API 在入队前为本轮回复预留的 ID，重试时保持不变。
  reply_message_id: string;
  // API 已保存的提问 ID。旧任务可能没有这个字段。
  user_message_id: string | undefined;
}

/**
 * 锁定会话时读取的归属信息和 Pi 续聊位置。
 */
interface StoredSession {
  memories: Pick<AgentMemory, 'id' | 'content'>[];
  reference_id: string | null;
  // 会话所属租户。
  tenant_id: string;
  // 租户内的用户标识。
  principal_id: string;
  // 首轮成功提交后保存的 Pi 会话头。
  pi_header: PiSessionSnapshot['header'] | null;
  // 上一轮结束时的 Pi 节点 ID。
  leaf_entry_id: string | null;
}

/**
 * 协调同一会话的执行顺序，并在一次事务内保存 Pi 上下文和聊天消息。
 */
@Injectable()
export class SessionRunService {
  private readonly logger = new Logger(SessionRunService.name);
  private readonly sandbox = sandboxConfig();
  private readonly userLimit = workerConfig().max_active_chats_per_user;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: ObjectStorage,
  ) {}

  /**
   * 运行一轮对话。重复投递的任务直接复用已保存的回复。
   * @param task 本轮提问、模型选择和消息标识。
   * @param onStart 取得执行名额后通知调用方开始计时。
   * @param onPreview 按生成顺序接收本轮正文和工具进度。
   * @param cancellation 用户主动停止生成的信号。
   * @returns 正常完成的回复正文，已保存中断片段时返回 null。
   * @throws 会话忙或用户名额已满时抛出 ChatCapacityBusy。模型或数据库出错时事务回滚。
   */
  async run(
    task: TurnIds & { prompt: string; provider: ModelProvider; has_attachments?: boolean | undefined },
    onStart?: () => void,
    onPreview?: (update: ReplyUpdate) => void,
    cancellation?: AbortSignal,
  ): Promise<string | null> {
    const { runPromptWithSession, referenceImages } = await import('@yt-agent/pi-adapter');
    const { prompt, provider, has_attachments, ...ids } = task;
    const { session_id } = ids;

    const lease = new ChatLease(this.dataSource, session_id);

    const prepared = await this.dataSource
      .transaction(async (tx) => {
        const session = await this.lockSession(tx, session_id, ids.user_message_id);
        const existing = await this.findReply(tx, ids);
        if (existing) return existing.content;
        await lease.acquire(tx, session.tenant_id, session.principal_id, this.userLimit);
        return session;
      })
      .catch(rethrowPreparationError);
    if (typeof prepared === 'string') return prepared;
    const trace = trackExecution(onPreview);

    try {
      // 模型执行和文件传输期间不持有数据库连接。
      const { result, savedCount, outputIds } = await lease.whileActive(async (leaseSignal) => {
        const signal = cancellation ? AbortSignal.any([leaseSignal, cancellation]) : leaseSignal;
        signal.throwIfAborted();
        const previous = await this.loadSnapshot(session_id, prepared, signal).catch(rethrowPreparationError);
        const attachments = has_attachments
          ? await this.loadAttachments(ids, signal).catch(rethrowPreparationError)
          : [];
        signal.throwIfAborted();
        onStart?.();
        const savedCount = previous?.entries.length ?? 0;
        const logFirstDelta = this.createFirstDeltaLogger(ids);
        const { sandbox, outputIds } = this.prepareSandbox(session_id, prepared, signal);
        const history =
          sandbox && previous
            ? await this.historyFiles(session_id, prepared, previous).catch(rethrowPreparationError)
            : [];
        if (prepared.reference_id && !history.length) throw new Error('本轮无法读取选定的历史文件');
        const result = await runPromptWithSession(prompt, {
          sandbox: sandbox && { ...sandbox, history },
          attachments,
          previous,
          provider,
          signal,
          onTextDelta(delta) {
            logFirstDelta(delta);
            onPreview?.(delta);
          },
          onTool: trace.update,
          onPlan: trace.updatePlan,
          onCompaction: trace.updateCompaction,
          memories: prepared.memories,
        });
        if (attachments.length) {
          const entry = result.snapshot.entries.findLast((item) => item.id === result.user_entry_id);
          if (!entry) throw new Error('缺少本轮图片对应的节点');
          await referenceImages(entry, attachments);
        }
        return { result, savedCount, outputIds };
      });

      await retrySave((retry) =>
        this.dataSource.transaction(async (tx) => {
          // 提交后连接中断时，先确认上一笔事务是否已经生效。
          if (retry && (await this.findReply(tx, ids))) return;
          await lease.finish(tx, prepared.leaf_entry_id);
          await this.saveSnapshot(tx, session_id, result.snapshot, savedCount);
          const memory =
            result.memory && (await saveMemory(tx, prepared, ids.reply_message_id, result.memory, MEMORY_LIMIT.count));
          const execution = trace.finish(result.cancelled ? 'cancelled' : 'completed', memory);
          await this.saveMessages(tx, ids, result, execution);
          if (!result.cancelled && !(await bindAttachments(tx, session_id, ids.reply_message_id, outputIds))) {
            throw new Error('无法关联本轮生成的文件');
          }
          await tx.insert('agent.token_usage', {
            ...result.usage,
            tenant_id: prepared.tenant_id,
            principal_id: prepared.principal_id,
            session_id,
            reply_message_id: ids.reply_message_id,
            pi_entry_id: result.assistant_entry_id,
            provider,
          });
        }),
      );
      return result.cancelled ? null : result.text;
    } catch (error) {
      // 没有助手正文时，只在仍持有租约的提问上记录中断，不创建虚假的 Pi 节点。
      const execution = trace.finish(cancellation?.aborted ? 'cancelled' : 'failed');
      // 本轮快照未提交，不能在历史里标记压缩成功。
      if (execution?.compaction === 'completed') execution.compaction = execution.status;
      const { user_message_id } = ids;
      if (execution && user_message_id) {
        await this.dataSource
          .transaction(async (tx) => {
            await lease.finish(tx, prepared.leaf_entry_id);
            await tx.update(
              AgentMessage,
              { id: user_message_id, session_id, role: 'user', pi_entry_id: IsNull() },
              { execution },
            );
          })
          .catch(() => lease.release());
      } else {
        await lease.release();
      }
      throw error;
    }
  }

  /**
   * 在申请执行权的短事务中锁住会话行，确保续聊位置和幂等检查一致。
   * @param tx 本轮事务。
   * @param session_id 目标会话 ID。
   * @returns 会话归属和上次续聊位置。
   * @throws 会话被占用时抛出 ChatCapacityBusy，会话不存在时直接报错。
   */
  private async lockSession(tx: EntityManager, session_id: string, user_message_id?: string): Promise<StoredSession> {
    const [session] = await tx.query<StoredSession[]>(
      `SELECT tenant_id, principal_id, pi_header, leaf_entry_id,
         ARRAY(SELECT json_build_object('id', m.id, 'content', m.content)
               FROM agent.memories m WHERE m.tenant_id=s.tenant_id AND m.principal_id=s.principal_id
               ORDER BY m.created_at, m.id LIMIT $3) AS memories,
         (SELECT reference_id FROM agent.messages WHERE session_id=$1 AND id=$2 AND role='user') AS reference_id
       FROM agent.sessions s WHERE id = $1 FOR NO KEY UPDATE SKIP LOCKED`,
      [session_id, user_message_id, MEMORY_LIMIT.count],
    );
    if (session) return session;

    // SKIP LOCKED 会跳过已锁定的行，再查一次才能区分占用和不存在。
    const rows = await tx.query('SELECT 1 FROM agent.sessions WHERE id = $1', [session_id]);
    if (rows.length === 0) throw new Error('会话不存在');
    throw new ChatCapacityBusy();
  }

  /** 仅 Worker 接触 OSS。工具只得到交付结果，数据库重试复用已上传的附件 ID。 */
  private prepareSandbox(session_id: string, owner: StoredSession, signal: AbortSignal) {
    const config = this.sandbox;
    const outputIds: string[] = [];
    const publish = async (name: string, content: Buffer) => {
      signal.throwIfAborted();
      const id = randomUUID();
      const object_key = this.storage.key(owner.tenant_id, session_id, id);
      const mime_type = 'application/octet-stream';
      await stageAttachments(this.dataSource, [{ id, session_id, name, mime_type, size: content.length, object_key }]);
      signal.throwIfAborted();
      const { retryTransfer } = await import('@yt-agent/pi-adapter');
      // 使用同一对象键且禁止覆盖。响应丢失时检查已写入的字节，避免创建第二份文件。
      await retryTransfer(async () => {
        try {
          await this.storage.put(object_key, content, mime_type, name);
        } catch (error) {
          signal.throwIfAborted();
          const failure = error as { status?: number; statusCode?: number; code?: string; cause?: { code?: string } };
          const status = failure?.status ?? failure?.statusCode;
          if (status ? status === 409 || status >= 500 || status === 408 : failure?.code || failure?.cause?.code) {
            const existing = await this.storage.get(object_key, content.length + 1).catch(() => undefined);
            if (existing?.equals(content)) return;
          }
          throw error;
        }
      }, signal);
      signal.throwIfAborted();
      outputIds.push(id);
    };
    return { sandbox: config && { config, publish }, outputIds };
  }

  /**
   * 只列出当前会话路径已绑定的文件，不把对象键、附件正文或未提交的文件发给模型。
   * @param session_id 当前会话。
   * @param owner 已锁定的租户和用户身份。
   * @param snapshot 本轮开始前的会话快照。
   * @returns 按最近消息排序的文件及延迟读取函数。
   */
  private async historyFiles(session_id: string, owner: StoredSession, snapshot: PiSessionSnapshot) {
    const entries = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
    const branch = new Set<string>();
    let id = snapshot.leaf_entry_id;
    while (id && !branch.has(id)) {
      const entry = entries.get(id);
      if (!entry) break;
      branch.add(id);
      id = entry.parentId;
    }
    if (!branch.size) return [];
    const params = [session_id, owner.tenant_id, owner.principal_id];
    const scope = `FROM agent.message_attachments a
      JOIN agent.messages m ON m.id=a.message_id AND m.session_id=a.session_id
      JOIN agent.sessions s ON s.id=m.session_id
      WHERE s.id=$1 AND s.tenant_id=$2 AND s.principal_id=$3 AND a.expires_at IS NULL`;
    const files = await this.dataSource.query<{ id: string; name: string; size: number; role: 'user' | 'assistant' }[]>(
      `SELECT a.id,a.name,a.size,m.role ${scope}
       AND ($5::uuid IS NULL OR a.id=$5) AND m.pi_entry_id=ANY($4::text[]) AND m.role IN ('user','assistant')
       ORDER BY m.created_at DESC,m.id,a.position LIMIT 24`,
      [...params, [...branch], owner.reference_id],
    );
    return files.map(({ id, name, size, role }) => ({
      name,
      size,
      role,
      selected: id === owner.reference_id,
      load: async (signal?: AbortSignal) => {
        signal?.throwIfAborted();
        const [file] = await this.dataSource.query<{ object_key: string | null; data: Buffer | null }[]>(
          `SELECT a.object_key,a.data ${scope} AND a.id=$4`,
          [...params, id],
        );
        if (!file) throw new Error('历史附件不可用');
        const key = file.object_key;
        if (!key && file.data) return file.data;
        if (!key) throw new Error('历史附件缺少内容');
        const { retryTransfer } = await import('@yt-agent/pi-adapter');
        return retryTransfer(() => this.storage.get(key, size + 1), signal);
      },
    }));
  }

  /** 通过消息或 Pi 节点定位同一会话的附件。历史图片按需读取，兼容尚未迁移的旧行。 */
  private async loadAttachments(
    {
      session_id,
      user_message_id,
      entryId,
      position,
    }: {
      session_id: string;
      user_message_id?: string | undefined;
      entryId?: string;
      position?: number;
    },
    signal: AbortSignal,
  ) {
    const files = await this.dataSource.query<
      { name: string; mime_type: string; object_key: string | null; size: number; data: Buffer }[]
    >(
      `SELECT a.name,a.mime_type,a.object_key,a.size,a.data FROM agent.message_attachments a
       JOIN agent.messages m ON m.id=a.message_id AND m.session_id=a.session_id
       WHERE m.session_id=$1 AND m.role='user' AND
         (m.id=$2 OR (m.pi_entry_id=$3 AND a.position=$4))
       ORDER BY a.position`,
      [session_id, user_message_id, entryId, position],
    );
    if (!files.length) throw new Error('未找到会话附件');
    return files.map(({ name, mime_type, object_key, size, data }) => {
      if (!object_key) return { name, mime_type, data };
      const load = async () => {
        const { retryTransfer } = await import('@yt-agent/pi-adapter');
        const bytes = await retryTransfer(() => this.storage.get(object_key, size + 1), signal).catch(() => {
          signal.throwIfAborted();
          throw new Error('读取附件失败，请稍后重试');
        });
        if (bytes.length !== size) throw new Error('附件大小与上传记录不一致');
        return bytes;
      };
      // 图片还会传给视觉模型。其余文件等沙箱创建后再从 OSS 读取。
      let image: Promise<Buffer> | undefined;
      return { name, mime_type, data: mime_type.startsWith('image/') ? () => (image ??= load()) : load };
    });
  }

  /**
   * 在占用用户名额前检查本轮是否已经提交，避免重试时重复调用模型。
   * @param tx 本轮事务。
   * @param ids 本轮会话和消息 ID。
   * @returns 已保存的助手回复，尚未提交时返回 null。
   */
  private findReply(tx: EntityManager, { session_id, reply_message_id }: TurnIds) {
    return tx.findOne(AgentMessage, {
      select: { content: true },
      where: { session_id, id: reply_message_id, role: 'assistant' },
    });
  }

  /**
   * 按写入顺序读取已保存的 Pi 节点，与会话头、续聊位置一起组装成快照。
   * @param session_id 读取节点所属的会话 ID。
   * @param session 已获得执行权的会话。
   * @returns 供 Pi 恢复上下文的快照。首轮尚无会话头时返回 undefined。
   */
  private async loadSnapshot(
    session_id: string,
    session: StoredSession,
    signal: AbortSignal,
  ): Promise<PiSessionSnapshot | undefined> {
    if (!session.pi_header) return undefined;

    const rows = await this.dataSource.query<{ payload: PiSessionSnapshot['entries'][number] }[]>(
      'SELECT payload FROM agent.session_entries WHERE session_id = $1 ORDER BY entry_seq',
      [session_id],
    );
    const snapshot = {
      header: session.pi_header,
      entries: rows.map((row) => row.payload),
      leaf_entry_id: session.leaf_entry_id,
    };
    const { restoreImages } = await import('@yt-agent/pi-adapter');
    await restoreImages(snapshot, async (entryId, position) => {
      signal.throwIfAborted();
      const files = await this.loadAttachments({ session_id, entryId, position }, signal);
      return files[0]!;
    });
    return snapshot;
  }

  /**
   * 从调用 Pi 前开始计时，每轮只记录首段正文的耗时和长度。
   * @param ids 用于定位本次回复的会话和消息 ID。
   * @returns 交给 Pi 的正文回调。
   */
  private createFirstDeltaLogger({ session_id, reply_message_id }: TurnIds): (delta: string) => void {
    // 每轮单独计时，避免同一个 Worker 并发执行时互相干扰。
    const startedAt = performance.now();
    let logged = false;

    return (delta) => {
      if (logged || !delta) return;
      logged = true;

      this.logger.log(
        JSON.stringify({
          event: 'prompt.first_text_delta',
          session_id,
          reply_message_id,
          first_delta_ms: Math.round(performance.now() - startedAt),
          chars: delta.length,
        }),
      );
    };
  }

  /**
   * 按原顺序追加本轮新增的 Pi 节点，首次写入会话头，并更新下一轮的起点。
   * @param tx 本轮事务。
   * @param session_id 需要更新的会话 ID。
   * @param snapshot Pi 返回的完整快照。
   * @param savedCount 调用 Pi 前已保存的节点数。
   * @throws 快照缺少续聊位置时中止本轮写入。
   */
  private async saveSnapshot(
    tx: EntityManager,
    session_id: string,
    snapshot: PiSessionSnapshot,
    savedCount: number,
  ): Promise<void> {
    if (!snapshot.leaf_entry_id) throw new Error('Pi 回复缺少会话节点');

    const newEntries = snapshot.entries.slice(savedCount);
    await tx.query(
      `
      INSERT INTO agent.session_entries (session_id, payload)
      SELECT $1, item FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS entries(item, seq)
      ORDER BY seq
    `,
      [session_id, JSON.stringify(newEntries)],
    );
    await tx.query(
      `
      UPDATE agent.sessions
      SET pi_header = COALESCE(pi_header, $2), leaf_entry_id = $3
      WHERE id = $1
    `,
      [session_id, snapshot.header, snapshot.leaf_entry_id],
    );
  }

  /**
   * 将已有提问关联到 Pi 节点，再用预留的 ID 保存助手回复。
   * @param tx 与保存快照共用的事务。
   * @param ids 本轮会话和消息 ID。
   * @param result Pi 返回的正文和节点信息。
   * @throws 指定的提问不存在或已关联节点时中止本轮写入。
   */
  private async saveMessages(
    tx: EntityManager,
    ids: TurnIds,
    result: PromptResult,
    execution: AgentMessage['execution'],
  ): Promise<void> {
    const { session_id, user_message_id, reply_message_id } = ids;

    if (user_message_id !== undefined) {
      const linked = await tx.update(
        AgentMessage,
        { id: user_message_id, session_id, role: 'user', pi_entry_id: IsNull() },
        { pi_entry_id: result.user_entry_id, execution: null },
      );
      if (linked.affected !== 1) throw new Error('无法关联本轮用户消息');
    }

    await tx.insert(AgentMessage, {
      id: reply_message_id,
      session_id,
      role: 'assistant',
      content: result.text,
      execution,
      pi_entry_id: result.assistant_entry_id,
    });
  }
}
