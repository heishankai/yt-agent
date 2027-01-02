import { randomUUID } from 'node:crypto';
import type { MemoryChange, TurnExecution } from '@yt-agent/types';
import type { EntityManager } from 'typeorm';
import { AgentMemory } from './entities/agent/agent-memory.entity';

type Owner = Pick<AgentMemory, 'tenant_id' | 'principal_id'>;

/** 多个聊天可能同时更新同一用户的偏好。只在提交变更时串行。 */
export async function lockMemories(tx: EntityManager, owner: Owner) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [owner.tenant_id, owner.principal_id]);
}

/** 与回复一起提交。并发冲突时保留最新偏好，正常保存聊天。 */
export async function saveMemory(
  tx: EntityManager,
  { tenant_id, principal_id }: Owner,
  source_message_id: string,
  change: MemoryChange,
  limit: number,
): Promise<TurnExecution['memory_event']> {
  const owner = { tenant_id, principal_id };
  if (change.action === 'delete') return { action: 'forget', id: change.id };
  await lockMemories(tx, owner);
  const repo = tx.getRepository(AgentMemory);
  const items = await repo.find({ select: { id: true, content: true }, where: owner });
  if (items.some((item) => item.content === change.content)) return;
  const id = randomUUID();
  const next = { id, content: change.content, source_message_id };
  if (change.action === 'add') {
    if (items.length >= limit) return;
    await repo.insert({ ...owner, ...next });
  } else {
    const old = items.find((item) => item.id === change.id);
    if (!old) return;
    const result = await repo.update({ ...owner, id: old.id }, { ...next, previous_content: old.content });
    if (!result.affected) return;
  }
  return { action: 'saved', id };
}
