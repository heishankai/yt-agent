import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import { ObjectStorage } from '@yt-agent/storage';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { ATTACHMENT_CLEANUP_QUEUE } from '@yt-agent/queue';

/** BullMQ 仅负责唤醒。数据库记录随删除事务提交，宕机或 Redis 清空后仍可继续清理。 */
@Processor(ATTACHMENT_CLEANUP_QUEUE)
export class AttachmentCleanup extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly db: DataSource,
    private readonly storage: ObjectStorage,
    @InjectQueue(ATTACHMENT_CLEANUP_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit() {
    await this.queue.upsertJobScheduler(
      'cleanup',
      { every: 30000 },
      { name: 'cleanup', opts: { removeOnComplete: true, removeOnFail: 20 } },
    );
  }

  async process() {
    await this.db.query(`DELETE FROM agent.message_attachments WHERE id IN (
      SELECT id FROM agent.message_attachments WHERE expires_at<=now()
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED)`);
    // 先领取任务，释放数据库连接后才访问 OSS。超时未完成的任务可再次领取。
    const rows = await this.db.query<{ object_key: string; attempts: number }[]>(`
      WITH claimed AS (
        UPDATE agent.oss_deletions SET retry_at=now()+interval '5 minutes'
        WHERE object_key IN (SELECT object_key FROM agent.oss_deletions WHERE retry_at<=now()
          ORDER BY retry_at LIMIT 20 FOR UPDATE SKIP LOCKED)
        RETURNING object_key,attempts
      ) SELECT * FROM claimed`);
    for (const { object_key, attempts } of rows) {
      try {
        await this.storage.remove(object_key);
      } catch {
        Logger.warn('OSS 附件删除失败，已安排重试', AttachmentCleanup.name);
        await this.db.query(
          `UPDATE agent.oss_deletions SET attempts=attempts+1,
          retry_at=now()+make_interval(secs=>$2) WHERE object_key=$1`,
          [object_key, Math.min(3600, 30 * 2 ** attempts)],
        );
        continue;
      }
      // 删除时签名可能尚未过期，稍后再清一次，避免迟到的 PUT 留下孤儿文件。
      await this.db.query(
        `WITH deferred AS (
        UPDATE agent.oss_deletions SET retry_at=recheck_at,recheck_at=NULL
        WHERE object_key=$1 AND recheck_at>now() RETURNING object_key
      ) DELETE FROM agent.oss_deletions WHERE object_key=$1 AND NOT EXISTS (SELECT FROM deferred)`,
        [object_key],
      );
    }
  }
}
