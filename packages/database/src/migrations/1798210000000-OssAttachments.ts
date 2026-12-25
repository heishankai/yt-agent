import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 旧记录先保留原文，迁移脚本逐条核验 OSS 回读结果后才释放 bytea。 */
export class OssAttachments1798210000000 implements MigrationInterface {
  async up(tx: QueryRunner) {
    await tx.query(`
      ALTER TABLE agent.message_attachments
        DROP CONSTRAINT message_attachments_pkey,
        ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
        ADD COLUMN session_id uuid REFERENCES agent.sessions(id) ON DELETE CASCADE,
        ADD COLUMN object_key text UNIQUE,
        ADD COLUMN size integer,
        ADD COLUMN expires_at timestamptz,
        ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
        ALTER COLUMN data DROP NOT NULL;

      UPDATE agent.message_attachments a SET session_id=m.session_id, size=octet_length(a.data)
        FROM agent.messages m WHERE m.id=a.message_id;

      ALTER TABLE agent.message_attachments
        ADD PRIMARY KEY(id), ADD UNIQUE(message_id,position),
        ALTER COLUMN message_id DROP NOT NULL, ALTER COLUMN position DROP NOT NULL,
        ALTER COLUMN session_id SET NOT NULL, ALTER COLUMN size SET NOT NULL,
        ADD CHECK ((message_id IS NULL) = (position IS NULL) AND (message_id IS NULL) = (expires_at IS NOT NULL)),
        ADD CHECK ((data IS NULL) <> (object_key IS NULL));

      CREATE INDEX attachment_expiry ON agent.message_attachments(expires_at) WHERE expires_at IS NOT NULL;
      CREATE INDEX attachment_session ON agent.message_attachments(session_id);

      CREATE TABLE agent.oss_deletions (
        object_key text PRIMARY KEY,
        retry_at timestamptz NOT NULL DEFAULT now(),
        attempts integer NOT NULL DEFAULT 0,
        recheck_at timestamptz
      );
      CREATE INDEX oss_deletions_due ON agent.oss_deletions(retry_at);

      -- 捕获消息、会话的级联删除以及未绑定文件的过期删除，回滚时清理记录也回滚。
      CREATE FUNCTION agent.queue_oss_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO agent.oss_deletions(object_key,recheck_at)
        VALUES (OLD.object_key, OLD.created_at + interval '1 hour');
        RETURN OLD;
      END $$;
      CREATE TRIGGER attachment_deleted AFTER DELETE ON agent.message_attachments
        FOR EACH ROW WHEN (OLD.object_key IS NOT NULL) EXECUTE FUNCTION agent.queue_oss_delete();
    `);
  }

  async down(tx: QueryRunner) {
    await tx.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT FROM agent.message_attachments WHERE object_key IS NOT NULL)
           OR EXISTS (SELECT FROM agent.oss_deletions) THEN
          RAISE EXCEPTION '请先恢复附件原文并完成 OSS 清理';
        END IF;
      END $$;
      DROP TRIGGER attachment_deleted ON agent.message_attachments;
      DROP FUNCTION agent.queue_oss_delete();
      DROP TABLE agent.oss_deletions;
      ALTER TABLE agent.message_attachments DROP COLUMN id, DROP COLUMN object_key, DROP COLUMN session_id,
        DROP COLUMN size, DROP COLUMN created_at, DROP COLUMN expires_at,
        ALTER COLUMN data SET NOT NULL, ALTER COLUMN message_id SET NOT NULL, ALTER COLUMN position SET NOT NULL;
      ALTER TABLE agent.message_attachments DROP CONSTRAINT message_attachments_message_id_position_key,
        ADD PRIMARY KEY(message_id,position);
    `);
  }
}
