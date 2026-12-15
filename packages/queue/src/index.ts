export { AGENT_RUN_QUEUE } from './queue-names.js';

export const PING_JOB_NAME = 'ping';

export const PROMPT_JOB_NAME = 'prompt';

export interface PromptJobData {
  prompt: string;
  /** 任务所属的会话 ID。旧版独立任务可省略。 */
  session_id?: string;
  /** 本次回复在 agent.messages 中的 ID，同一任务重试时复用。 */
  reply_message_id?: string;
  /** 本次用户提问在 agent.messages 中的 ID，用于定位读取历史消息的截止位置。 */
  user_message_id?: string;
}

/** 迁移前已入队的任务可能指向旧子分支，其 ID 现在是独立会话的 ID。 */
export function jobSessionId(data?: Partial<PromptJobData> & { branch_id?: string }): string | undefined {
  return data?.session_id ? (data.branch_id ?? data.session_id) : undefined;
}
