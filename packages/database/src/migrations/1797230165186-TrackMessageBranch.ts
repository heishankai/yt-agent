import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TrackMessageBranch1797230165186 implements MigrationInterface {
  /**
   * 记录提问提交时所属的分支，供 Worker 写入 Pi 节点前查询。
   * @param queryRunner 本次迁移的数据库连接。
   * @returns 字段创建后结束。
   */
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE agent.messages ADD COLUMN submitted_branch_id uuid');
  }

  /**
   * 移除提问提交时的分支标识。
   * @param queryRunner 本次回滚的数据库连接。
   * @returns 字段删除后结束。
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE agent.messages DROP COLUMN submitted_branch_id');
  }
}
