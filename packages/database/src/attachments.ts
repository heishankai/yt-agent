import type { EntityManager } from 'typeorm';
import type { AgentMessageAttachment } from './entities/agent/agent-message-attachment.entity';

type PendingAttachment = Pick<AgentMessageAttachment, 'id' | 'session_id' | 'name' | 'mime_type' | 'size'> & {
  object_key: string;
};

/** 上传前登记对象，未随消息提交的文件交给已有的过期清理任务。 */
export async function stageAttachments(db: Pick<EntityManager, 'query'>, files: PendingAttachment[]) {
  await db.query(
    `INSERT INTO agent.message_attachments(id,session_id,name,mime_type,size,object_key,expires_at)
     SELECT id,session_id,name,mime_type,size,object_key,now()+interval '24 hours'
     FROM jsonb_to_recordset($1) AS f(id uuid,session_id uuid,name text,mime_type text,size int,object_key text)`,
    [JSON.stringify(files)],
  );
}

/** 提问和回复均在保存消息的事务中按顺序认领临时附件。调用者在数量不符时回滚。 */
export async function bindAttachments(tx: EntityManager, session_id: string, message_id: string, ids: string[]) {
  if (!ids.length) return true;
  const [, bound] = await tx.query(
    `UPDATE agent.message_attachments a SET message_id=$2, position=f.n-1, expires_at=NULL
     FROM unnest($3::uuid[]) WITH ORDINALITY AS f(id,n)
     WHERE a.session_id=$1 AND a.id=f.id AND a.expires_at>clock_timestamp()`,
    [session_id, message_id, ids],
  );
  return bound === ids.length;
}
