import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MessageAttachments1798200000000 implements MigrationInterface {
  async up(tx: QueryRunner) {
    await tx.query(`
      CREATE TABLE agent.message_attachments (
        message_id uuid NOT NULL REFERENCES agent.messages(id) ON DELETE CASCADE,
        position integer NOT NULL,
        name text NOT NULL,
        mime_type text NOT NULL,
        data bytea NOT NULL,
        PRIMARY KEY (message_id, position)
      )
    `);
  }

  async down(tx: QueryRunner) {
    await tx.query('DROP TABLE agent.message_attachments');
  }
}
