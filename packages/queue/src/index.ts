import type { ExecutionStatus, ModelProvider, PlanStep, ReplyProgress, ToolProgress } from '@yt-agent/types';

export type { ExecutionStatus, PlanStep, ToolProgress, TurnExecution } from '@yt-agent/types';

export { AGENT_RUN_QUEUE, ATTACHMENT_CLEANUP_QUEUE } from './queue-names.js';

export const PING_JOB_NAME = 'ping';

export const PROMPT_JOB_NAME = 'prompt';

/** 模型切换上线前的旧任务没有 provider，恢复时沿用当时的千问。 */
export const LEGACY_PROMPT_PROVIDER = 'qwen' satisfies ModelProvider;

/** 写入 BullMQ 任务进度，同时通过队列事件通知正在执行的 Worker。 */
export const CANCEL_REQUESTED = 'cancel_requested';

/** 仅用于数据库暂时不可用。首次执行后最多再等 2、4、8 秒。 */
export const DB_RETRY = { attempts: 4, backoff: { type: 'exponential', delay: 2000 } } as const;

export interface PromptJobData {
  prompt: string;
  /** 附件保存在消息下，队列只传读取标记。 */
  has_attachments?: boolean;
  /** 每轮入队时确定。旧任务沿用千问。 */
  provider?: ModelProvider;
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

export type ReplyUpdate = string | ToolProgress | { plan: PlanStep[] } | { compaction: ExecutionStatus };

export interface ReplyDelta extends ReplyProgress {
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

/** 每次执行独立缓存，旧 Worker 退出时不会清掉重试中的预览。 */
export function replyPreviewKey(reply_message_id: string, attempt: number): string {
  return `${replyChannel(reply_message_id)}:${attempt}`;
}
