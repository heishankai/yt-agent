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

export interface ReplyDelta {
  // BullMQ 每次重新执行都会递增，防止把两次生成的内容拼接在一起。
  attempt: number;
  // 当前执行从 0 开始的片段序号。
  seq: number;
  // 本次新生成的正文。
  delta: string;
}

/**
 * 用服务端生成的回复 ID 定位实时频道。
 * @param reply_message_id 本轮预留的助手消息 ID。
 * @returns Redis Pub/Sub 频道名。
 */
export function replyChannel(reply_message_id: string): string {
  return `yt-agent:reply:${reply_message_id}`;
}
