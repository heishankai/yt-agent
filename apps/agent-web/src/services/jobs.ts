import { request } from '@umijs/max';
import { API_PREFIX } from '@yt-agent/constants';
import type { ApiResponse } from '@yt-agent/types';

interface JobStatus {
  job_id: string;
  state: string;
  result: string | null;
  failure_message?: string;
}

/**
 * 查询指定会话中模型任务的状态和回复。
 * @param session_id 会话 ID
 * @param job_id 提交问题时返回的任务 ID
 * @returns 包含任务状态和回复的接口响应
 */
export function getJobStatus(session_id: string, job_id: string) {
  return request<ApiResponse<JobStatus>>(
    `${API_PREFIX}/sessions/${encodeURIComponent(session_id)}/runs/${encodeURIComponent(job_id)}`,
  );
}

export async function retryPromptJob(session_id: string, job_id: string) {
  const response = await request<ApiResponse<{ job_id: string }>>(
    `${API_PREFIX}/sessions/${encodeURIComponent(session_id)}/runs/${encodeURIComponent(job_id)}/retry`,
    { method: 'POST' },
  );
  if (!response.success) throw new Error(response.message || '重试失败');
}

/**
 * 向指定会话提交问题，返回模型任务 ID。
 * @param session_id 会话 ID
 * @param prompt 用户输入的问题
 * @returns 包含任务 ID 的接口响应
 */
export function submitPromptJob(session_id: string, prompt: string) {
  return request<ApiResponse<{ job_id: string }>>(`${API_PREFIX}/sessions/${encodeURIComponent(session_id)}/runs`, {
    method: 'POST',
    data: { prompt },
  });
}
