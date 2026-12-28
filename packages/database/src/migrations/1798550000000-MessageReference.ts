import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MessageReference1798550000000 implements MigrationInterface {
  async up(tx: QueryRunner) {
    await tx.query(`
      ALTER TABLE agent.messages ADD COLUMN reference_id uuid
        REFERENCES agent.message_attachments(id) ON DELETE SET NULL;
      CREATE INDEX message_reference ON agent.messages(reference_id) WHERE reference_id IS NOT NULL;
    `);
  }

  async down(tx: QueryRunner) {
    await tx.query('ALTER TABLE agent.messages DROP COLUMN reference_id');
  }
}
