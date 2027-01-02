export interface ApiResponse<T> {
  code: number;
  data: T | null;
  message: string;
  success: boolean;
}

export type ModelProvider = 'qwen' | 'openai';

export type ExecutionStatus = 'running' | 'completed' | 'failed' | 'cancelled';

/** 面向用户的工具进度，不包含调用参数和返回值。 */
export interface ToolProgress {
  tool_call_id: string;
  label: string;
  status: ExecutionStatus;
  started_at?: number;
  duration_ms?: number;
}

export interface PlanStep {
  step: string;
  status: 'pending' | 'in_progress' | 'completed';
}

/** 工具按调用 ID 合并，计划和自动压缩取本轮最新状态。 */
export interface ReplyProgress {
  tools?: ToolProgress[];
  plan?: PlanStep[];
  compaction?: ExecutionStatus;
}

export interface PersonalMemory {
  id: string;
  content: string;
}

/** Pi 仅引用本轮可见的记忆版本。 */
export type MemoryChange =
  | { action: 'add'; content: string }
  | { action: 'edit'; id: string; content: string }
  | { action: 'delete'; id: string };

export interface TurnExecution {
  compaction?: Exclude<ExecutionStatus, 'running'>;
  memory_event?: { id: string; action: 'saved' | 'forget' };
  plan?: PlanStep[];
  status: Exclude<ExecutionStatus, 'running'>;
  duration_ms: number;
  tools: ToolProgress[];
}

export interface ChatModel {
  provider: ModelProvider;
  name: string;
  model_id: string;
  available: boolean;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  total_tokens: number;
}

export interface ModelUsage extends TokenUsage {
  provider: string;
  model_id: string;
}

export interface TurnUsage extends ModelUsage {
  reply_message_id: string | null;
  context_tokens: number | null;
  context_window: number | null;
  auto_compaction: boolean | null;
  created_at: string;
}

/** 一次上传的短期授权。消息只携带 id，签名 URL 不写入历史。 */
export interface AttachmentUpload {
  id: string;
  url: string;
  headers: Record<string, string>;
}

export interface MessageAttachment {
  id?: string;
  name: string;
  mime_type: string;
  size: number;
}
