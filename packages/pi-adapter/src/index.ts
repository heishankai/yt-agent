import {
  createAgentSession,
  SessionManager,
  type SessionEntry,
  type SessionHeader,
} from '@earendil-works/pi-coding-agent';

/** PostgreSQL 恢复 Pi 会话时需要的原生记录和续聊位置。 */
export interface PiSessionSnapshot {
  header: SessionHeader;
  entries: SessionEntry[];
  leaf_entry_id: string | null;
}

/**
 * 创建使用内存保存对话历史的 Pi 会话。调用方负责在使用完毕后调用 session.dispose()。
 * @param cwd 本次任务的工作目录。
 * @param agentDir Pi 读取模型配置和会话设置的目录。
 * @param snapshot 可选的历史记录，按保存时的节点恢复当前会话。
 * @returns 已准备好的 Pi 会话。
 */
export async function createPiSession(cwd: string, agentDir: string, snapshot?: PiSessionSnapshot) {
  const manager = snapshot
    ? SessionManager.inMemory(cwd, undefined, [snapshot.header, ...snapshot.entries])
    : SessionManager.inMemory(cwd);

  if (snapshot) {
    if (snapshot.leaf_entry_id === null) manager.resetLeaf();
    else manager.branch(snapshot.leaf_entry_id);
  }

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: manager,
    tools: [],
  });

  return session;
}

// 从包入口公开 runPrompt，供 Worker 通过 @yt-agent/pi-adapter 导入。
export { runPrompt, runPromptWithSession } from './run-prompt.js';
