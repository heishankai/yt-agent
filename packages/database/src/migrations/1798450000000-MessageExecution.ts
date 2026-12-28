import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MessageExecution1798450000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE agent.messages ADD COLUMN execution jsonb');
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE agent.messages DROP COLUMN execution');
  }
}
