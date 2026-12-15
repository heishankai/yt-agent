import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * 一条记录对应 agent.sessions 表中的一次会话。
 */
@Entity({ schema: 'agent', name: 'sessions' })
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

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;
}
