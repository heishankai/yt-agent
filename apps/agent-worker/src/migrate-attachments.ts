import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { postgresOptions, type AgentMessageAttachment } from '@yt-agent/database';
import { ObjectStorage } from '@yt-agent/storage';
import type { PiSessionSnapshot } from '@yt-agent/pi-adapter' with { 'resolution-mode': 'import' };

/** 逐条消息迁移。临时对象纳入正常的过期清理，失败重跑不影响原件，也不长时间占用事务。 */
export async function migrateAttachments(db: DataSource, storage: ObjectStorage, sessionId?: string) {
  const { referenceImages } = await import('@yt-agent/pi-adapter');
  let count = 0;
  while (true) {
    const [message] = await db.query<{ message_id: string; session_id: string; tenant_id: string }[]>(
      `
      SELECT a.message_id,a.session_id,s.tenant_id FROM agent.message_attachments a
      JOIN agent.sessions s ON s.id=a.session_id WHERE a.data IS NOT NULL AND ($1::uuid IS NULL OR a.session_id=$1) LIMIT 1`,
      [sessionId],
    );
    if (!message) return count;
    const { message_id, session_id, tenant_id } = message;
    const files = await db.query<(AgentMessageAttachment & { data: Buffer })[]>(
      'SELECT * FROM agent.message_attachments WHERE message_id=$1 AND data IS NOT NULL ORDER BY position',
      [message_id],
    );
    const staged: string[] = [];
    for (const file of files) {
      const id = randomUUID();
      const key = storage.key(tenant_id, session_id, id);
      await db.query(
        `INSERT INTO agent.message_attachments(id,session_id,name,mime_type,size,object_key,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,now()+interval '24 hours')`,
        [id, session_id, file.name, file.mime_type, file.size, key],
      );
      await storage.put(key, file.data, file.mime_type);
      if (!file.data.equals(await storage.get(key))) throw new Error('OSS 原件校验失败，未替换旧附件');
      staged.push(id);
    }
    await db.transaction(async (tx) => {
      const [session] = await tx.query(
        `SELECT run_expires_at>now() AS running FROM agent.sessions WHERE id=$1 FOR UPDATE`,
        [session_id],
      );
      if (!session || session.running) throw new Error('会话已删除或正忙，请稍后重试');
      const [entry] = await tx.query<{ payload: PiSessionSnapshot['entries'][number] }[]>(
        `SELECT e.payload FROM agent.messages m JOIN agent.session_entries e
        ON m.session_id=e.session_id AND m.pi_entry_id=e.entry_id WHERE m.id=$1`,
        [message_id],
      );
      if (entry) {
        await referenceImages(entry.payload, files);
        await tx.query('UPDATE agent.session_entries SET payload=$3 WHERE session_id=$1 AND entry_id=$2', [
          session_id,
          entry.payload.id,
          JSON.stringify(entry.payload),
        ]);
      }
      const [, deleted] = await tx.query(
        'DELETE FROM agent.message_attachments WHERE message_id=$1 AND data IS NOT NULL',
        [message_id],
      );
      const [, bound] = await tx.query(
        `UPDATE agent.message_attachments a SET message_id=$1,position=f.n-1,expires_at=NULL
        FROM unnest($2::uuid[]) WITH ORDINALITY AS f(id,n) WHERE a.id=f.id AND a.expires_at>now()`,
        [message_id, staged],
      );
      if (deleted !== files.length || bound !== deleted) throw new Error('迁移期间附件已变化，请重试');
    });
    count += files.length;
  }
}

async function main() {
  const db = await new DataSource(postgresOptions()).initialize();
  try {
    console.log('已迁移附件数量', await migrateAttachments(db, new ObjectStorage()));
  } finally {
    await db.destroy();
  }
}

if (require.main === module)
  void main().catch((error) => {
    console.error('附件迁移中断，已保留未完成的原件', error.code ?? error.name);
    process.exitCode = 1;
  });
