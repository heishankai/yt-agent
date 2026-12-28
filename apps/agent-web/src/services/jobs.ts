import { request } from '@umijs/max';
import { API_PREFIX } from '@yt-agent/constants';
import type { ApiResponse, ModelProvider } from '@yt-agent/types';

interface JobStatus {
  job_id: string;
  state: string;
  result: string | null;
  failure_message?: string;
}

/**
 * 构建会话任务地址，提交新任务时省略任务 ID。
 * @param session_id 会话 ID。
 * @param job_id 已提交的任务 ID。
 * @returns 同源 API 路径。
 */
function runUrl(session_id: string, job_id?: string) {
  const runs = `${API_PREFIX}/sessions/${encodeURIComponent(session_id)}/runs`;
  return job_id === undefined ? runs : `${runs}/${encodeURIComponent(job_id)}`;
}

/**
 * 查询指定会话中模型任务的状态和回复。
 * @param session_id 会话 ID
 * @param job_id 提交问题时返回的任务 ID
 * @returns 包含任务状态和回复的接口响应
 */
export function getJobStatus(session_id: string, job_id: string) {
  return request<ApiResponse<JobStatus>>(runUrl(session_id, job_id), { skipErrorHandler: true });
}

/**
 * 向指定会话提交问题，返回模型任务 ID。
 * @param session_id 会话 ID
 * @param prompt 用户输入的问题
 * @param provider 本轮选定的模型服务
 * @returns 包含任务 ID 的接口响应
 */
export function submitPromptJob(
  session_id: string,
  prompt: string,
  provider: ModelProvider,
  attachments: string[] = [],
  reference_id?: string,
) {
  return request<ApiResponse<{ job_id: string }>>(runUrl(session_id), {
    method: 'POST',
    data: { prompt, provider, reference_id, attachments: attachments.length ? attachments : undefined },
  });
}

/** 仅在用户主动停止时取消后台任务，最终状态仍由原来的事件流或轮询确认。 */
export function cancelPromptJob(session_id: string, job_id: string) {
  return request(`${runUrl(session_id, job_id)}/cancel`, { method: 'POST' });
}

/**
 * 用浏览器原生 SSE 接收本轮预览，任务归属由服务端校验。
 * @param session_id 当前会话 ID。
 * @param job_id 提交任务时返回的 ID。
 * @returns 可以随时关闭的事件连接。
 */
export function openReplyStream(session_id: string, job_id: string) {
  return new EventSource(`${runUrl(session_id, job_id)}/stream`);
}
