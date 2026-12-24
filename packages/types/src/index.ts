export interface ApiResponse<T> {
  code: number;
  data: T | null;
  message: string;
  success: boolean;
}

export type ModelProvider = 'qwen' | 'openai';

/** 面向用户的工具进度，不包含调用参数和返回值。 */
export interface ToolProgress {
  tool_call_id: string;
  label: string;
  status: 'running' | 'completed' | 'failed';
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
  created_at: string;
}
