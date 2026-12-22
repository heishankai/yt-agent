import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * 一条记录对应 agent.sessions 表中的一次会话。
 */
@Entity({ schema: 'agent', name: 'sessions' })
@Index('sessions_active_owner_idx', { synchronize: false })
@Index('sessions_owner_created_idx', { synchronize: false })
export class AgentSession {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'sessions_pkey' })
  id!: string;

  @Column({ type: 'text' })
  tenant_id!: string;

  @Column({ type: 'text' })
  principal_id!: string;

  @Column({ type: 'text', default: '新会话' })
  title!: string;

  @Column({ type: 'text', nullable: true, select: false })
  leaf_entry_id!: string | null;

  // 仅 Worker 读写。每次执行生成新 ID，避免旧任务覆盖接管者的结果。
  @Column({ type: 'uuid', nullable: true, select: false })
  run_lease_id!: string | null;

  // PostgreSQL 时钟判断租约是否仍然有效。
  @Column({ type: 'timestamptz', nullable: true, select: false })
  run_expires_at!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;
}
