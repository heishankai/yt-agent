import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AgentMessage } from '@yt-agent/database';
import type { PiSessionSnapshot } from '@yt-agent/pi-adapter' with { 'resolution-mode': 'import' };
import { DataSource, type EntityManager, IsNull } from 'typeorm';

const MAX_ACTIVE_CHATS_PER_USER = 5;

/** 让队列稍后再试；当前任务尚未开始调用模型。 */
export class ChatCapacityBusy extends Error {}

interface StoredSession {
  tenant_id: string;
  principal_id: string;
  pi_header: PiSessionSnapshot['header'] | null;
  leaf_entry_id: string | null;
}

@Injectable()
export class SessionRunService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** 运行一轮对话。取得会话锁和用户名额后通知调用方开始计时；重放已保存的回复时直接返回。 */
  async run(
    session_id: string,
    reply_message_id: string,
    prompt: string,
    user_message_id?: string,
    onStart?: () => void,
  ): Promise<string> {
    const { runPromptWithSession } = await import('@yt-agent/pi-adapter');

    return this.dataSource.transaction(async (tx) => {
      // 持锁到本轮提交，避免两个任务同时从同一个位置续聊。
      const session = await this.lockSession(tx, session_id);
      const replyKey = { session_id, id: reply_message_id, role: 'assistant' as const };
      const existing = await tx.findOne(AgentMessage, { select: { content: true }, where: replyKey });
      if (existing) return existing.content;

      await this.reserveUserSlot(tx, session);
      onStart?.();
      const previous = await this.loadSnapshot(tx, session_id, session);
      const savedCount = previous?.entries.length ?? 0;
      const { text, snapshot, user_entry_id, assistant_entry_id } = await runPromptWithSession(prompt, previous);

      await this.saveSnapshot(tx, session_id, snapshot, savedCount);
      if (user_message_id !== undefined) {
        await this.linkUserMessage(tx, session_id, user_message_id, user_entry_id);
      }
      await tx.insert(AgentMessage, { ...replyKey, content: text, pi_entry_id: assistant_entry_id });
      return text;
    });
  }

  /** 同一聊天已有任务持锁时立即返回队列，避免占用 Worker 等待数据库。 */
  private async lockSession(tx: EntityManager, session_id: string): Promise<StoredSession> {
    const [session] = await tx.query<StoredSession[]>(
      `SELECT tenant_id, principal_id, pi_header, leaf_entry_id
       FROM agent.sessions WHERE id = $1 FOR NO KEY UPDATE SKIP LOCKED`,
      [session_id],
    );
    if (session) return session;

    const rows = await tx.query('SELECT 1 FROM agent.sessions WHERE id = $1', [session_id]);
    if (rows.length === 0) throw new Error('会话不存在');
    throw new ChatCapacityBusy();
  }

  /**
   * 每个租户下的用户有五个执行名额，所有 Worker 竞争同一组事务锁。
   * 只取第一个可用名额。提交、回滚或数据库连接断开都会释放它。
   */
  private async reserveUserSlot(tx: EntityManager, { tenant_id, principal_id }: StoredSession): Promise<void> {
    const slots = await tx.query(
      `SELECT slot FROM generate_series(1, $3::int) AS slots(slot)
       WHERE pg_try_advisory_xact_lock(hashtextextended(
         jsonb_build_array('yt-agent.chat', $1::text, $2::text, slot)::text, 0
       ))
       LIMIT 1`,
      [tenant_id, principal_id, MAX_ACTIVE_CHATS_PER_USER],
    );
    if (slots.length === 0) throw new ChatCapacityBusy();
  }

  /**
   * 按写入顺序读取已保存的 Pi 节点，与会话头、续聊位置一起组装成快照。
   * @returns 供 Pi 恢复上下文的快照。首轮尚无会话头时返回 undefined。
   */
  private async loadSnapshot(
    tx: EntityManager,
    session_id: string,
    session: StoredSession,
  ): Promise<PiSessionSnapshot | undefined> {
    if (!session.pi_header) return undefined;

    const rows = await tx.query<{ payload: PiSessionSnapshot['entries'][number] }[]>(
      'SELECT payload FROM agent.session_entries WHERE session_id = $1 ORDER BY entry_seq',
      [session_id],
    );
    return {
      header: session.pi_header,
      entries: rows.map((row) => row.payload),
      leaf_entry_id: session.leaf_entry_id,
    };
  }

  /**
   * 按原顺序追加本轮新增的 Pi 节点，首次写入会话头，并更新下一轮的起点。
   * @param savedCount 调用 Pi 前已保存的节点数，用于截取快照中新增的部分。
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
   * 将 API 已保存的用户提问与 Pi 在本轮生成的用户消息节点关联起来。
   * @param user_message_id 提问在 agent.messages 中的 ID。
   * @param user_entry_id 同一条提问在 Pi 会话中的节点 ID。
   * @throws 未匹配到当前会话中尚待关联的用户消息时抛错，使本轮写入回滚。
   */
  private async linkUserMessage(
    tx: EntityManager,
    session_id: string,
    user_message_id: string,
    user_entry_id: string,
  ): Promise<void> {
    const linked = await tx.update(
      AgentMessage,
      { id: user_message_id, session_id, role: 'user', pi_entry_id: IsNull() },
      { pi_entry_id: user_entry_id },
    );
    if (linked.affected !== 1) throw new Error('无法关联本轮用户消息');
  }
}
