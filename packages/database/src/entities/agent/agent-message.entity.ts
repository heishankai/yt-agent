import type { TurnExecution } from '@yt-agent/types';
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * 会话中的一条消息。用户提问和模型回复通过 session_id 归入同一会话。
 */
@Entity({ schema: 'agent', name: 'messages' })
@Index('messages_session_created_idx', { synchronize: false })
export class AgentMessage {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'messages_pkey' })
  id!: string;

  @Column({ type: 'uuid' })
  session_id!: string;

  @Column({ type: 'text', nullable: true })
  pi_entry_id!: string | null;

  @Column({ type: 'text' })
  role!: 'user' | 'assistant';

  @Column({ type: 'text' })
  content!: string;

  @Column({ type: 'jsonb', nullable: true })
  execution!: TurnExecution | null;

  @Column({ type: 'uuid', nullable: true })
  reference_id!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;
}
