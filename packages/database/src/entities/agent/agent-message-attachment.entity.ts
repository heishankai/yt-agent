import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity({ schema: 'agent', name: 'message_attachments' })
@Unique(['message_id', 'position'])
export class AgentMessageAttachment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('uuid')
  session_id!: string;

  @Column('uuid', { nullable: true })
  message_id!: string | null;

  @Column('integer', { nullable: true })
  position!: number | null;

  @Column('text')
  name!: string;

  @Column('text')
  mime_type!: string;

  @Column('integer')
  size!: number;

  @Column('text', { nullable: true, unique: true })
  object_key!: string | null;

  @Column('timestamptz', { nullable: true })
  expires_at!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;

  /** 仅兼容尚未迁移的旧附件。 */
  @Column('bytea', { select: false, nullable: true })
  data!: Buffer | null;
}
