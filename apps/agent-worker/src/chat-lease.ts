import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';

const LEASE_SECONDS = 60;
const RENEW_MS = (LEASE_SECONDS * 1000) / 3;

/**
 * 会话被占用或用户名额不足，交回队列稍后再试。
 */
export class ChatCapacityBusy extends Error {}

/** 模型已开始执行，失去执行权后不能再把整轮当作排队任务。 */
export class ChatLeaseLost extends Error {}

/**
 * 单轮执行权。相同任务每次执行都有新的租约，不能用固定的回复 ID 代替。
 */
export class ChatLease {
  private readonly lease_id = randomUUID();

  constructor(
    private readonly db: DataSource,
    private readonly session_id: string,
  ) {}

  /**
   * 在已有会话行锁的短事务内，串行检查同一用户的额度并登记本轮执行权。
   * @param tx 已锁定目标会话的事务。
   * @param tenant_id 租户 ID。
   * @param principal_id 租户内的用户 ID。
   * @param limit 所有 Worker 共享的用户并发上限。
   * @throws 名额用完时抛出 ChatCapacityBusy。
   */
  async acquire(tx: EntityManager, tenant_id: string, principal_id: string, limit: number): Promise<void> {
    // 单独一条语句取得用户锁，下一条语句才能读到刚刚提交的其他会话租约。
    await tx.query(
      `SELECT pg_advisory_xact_lock(hashtextextended(
        jsonb_build_array('yt-agent.chat.owner', $1::text, $2::text)::text, 0
      ))`,
      [tenant_id, principal_id],
    );
    const [, affected] = await tx.query(
      `UPDATE agent.sessions
       SET run_lease_id = $2, run_expires_at = clock_timestamp() + $3 * interval '1 second'
       WHERE id = $1 AND (run_lease_id IS NULL OR run_expires_at <= clock_timestamp())
         AND (SELECT count(*) FROM agent.sessions
              WHERE tenant_id = $4 AND principal_id = $5
                AND run_lease_id IS NOT NULL AND run_expires_at > clock_timestamp()) < $6`,
      [this.session_id, this.lease_id, LEASE_SECONDS, tenant_id, principal_id, limit],
    );
    if (!affected) throw new ChatCapacityBusy();
  }

  /**
   * 只续期仍有效且属于本次执行的租约，已过期的任务不能自行恢复执行权。
   * @throws 失去执行权时抛出 ChatCapacityBusy。
   */
  private async renew(): Promise<void> {
    const [, affected] = await this.db.query(
      `UPDATE agent.sessions SET run_expires_at = clock_timestamp() + $3 * interval '1 second'
       WHERE id = $1 AND run_lease_id = $2 AND run_expires_at > clock_timestamp()`,
      [this.session_id, this.lease_id, LEASE_SECONDS],
    );
    if (!affected) throw new ChatLeaseLost('会话执行权已失效');
  }

  /**
   * 模型运行期间定时借用连接续期。续期失败通知 Pi 停止，结束时等待在途续期。
   * @param generate 恢复快照并调用模型的操作。
   * @returns 仍持有执行权时生成的结果。
   */
  async whileActive<T>(generate: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let pending: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (pending || controller.signal.aborted) return;
      pending = this.renew()
        .catch((error) => controller.abort(error))
        .finally(() => {
          pending = undefined;
        });
    }, RENEW_MS);
    timer.unref();
    try {
      return await generate(controller.signal);
    } finally {
      clearInterval(timer);
      await pending;
      controller.signal.throwIfAborted();
    }
  }

  /**
   * 提交前核验执行权和最初读取的续聊位置。清空租约与保存整轮结果在同一事务提交。
   * @param tx 保存本轮结果的短事务。
   * @param leaf_entry_id 调用 Pi 之前的最后一个节点，首轮为 null。
   * @throws 其他执行已接管、租约过期或上下文变化时拒绝写入。
   */
  async finish(tx: EntityManager, leaf_entry_id: string | null): Promise<void> {
    const [, affected] = await tx.query(
      `UPDATE agent.sessions SET run_lease_id = NULL, run_expires_at = NULL
       WHERE id = $1 AND run_lease_id = $2 AND run_expires_at > clock_timestamp()
         AND leaf_entry_id IS NOT DISTINCT FROM $3`,
      [this.session_id, this.lease_id, leaf_entry_id],
    );
    if (!affected) throw new ChatLeaseLost('会话执行权已失效');
  }

  /**
   * 运行或保存失败后只释放本轮名额。数据库不可用时由过期时间负责回收。
   */
  async release(): Promise<void> {
    try {
      await this.db.query(
        `UPDATE agent.sessions SET run_lease_id = NULL, run_expires_at = NULL
         WHERE id = $1 AND run_lease_id = $2`,
        [this.session_id, this.lease_id],
      );
    } catch {
      Logger.warn(
        JSON.stringify({ event: 'prompt.lease_release_failed', session_id: this.session_id }),
        ChatLease.name,
      );
    }
  }
}
