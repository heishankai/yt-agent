import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MemoryUndo1798700000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query('ALTER TABLE agent.memories ADD COLUMN previous_content text');
  }

  async down(runner: QueryRunner) {
    await runner.query('ALTER TABLE agent.memories DROP COLUMN previous_content');
  }
}
