import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity({ schema: 'agent', name: 'memories' })
@Unique('memories_owner_content_key', ['tenant_id', 'principal_id', 'content'])
export class AgentMemory {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  tenant_id!: string;

  @Column({ type: 'text' })
  principal_id!: string;

  @Column({ type: 'text' })
  content!: string;

  // 仅保留上一个版本供撤销，正常读取不加载。
  @Column({ type: 'text', nullable: true, select: false })
  previous_content!: string | null;

  @Column({ type: 'uuid' })
  source_message_id!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;
}
