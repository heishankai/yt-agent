import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UsageCompaction1798800000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    // 历史回复没有记录 Pi 的开关状态，保留 NULL。
    await runner.query('ALTER TABLE agent.token_usage ADD COLUMN auto_compaction boolean');
  }

  async down(runner: QueryRunner) {
    await runner.query('ALTER TABLE agent.token_usage DROP COLUMN auto_compaction');
  }
}
