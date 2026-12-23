import { request } from '@umijs/max';
import { API_PREFIX } from '@yt-agent/constants';
import type { ApiResponse } from '@yt-agent/types';

interface SessionItem {
  id: string;
  tenant_id: string;
  principal_id: string;
  title: string;
  created_at: string;
}

export interface Chat {
  session_id: string;
  title: string;
}

/**
 * 查询侧栏中的聊天记录。
 * @returns 当前用户可以直接打开的聊天列表。
 */
export async function getChats(): Promise<Chat[]> {
  const res = await request<ApiResponse<Chat[]>>(`${API_PREFIX}/sessions/chats`);
  if (!res.success || !Array.isArray(res.data)) throw new Error(res.message || '查询聊天失败');
  return res.data;
}

/**
 * 为当前用户创建一条会话。
 * @returns 后端保存的新会话。
 */
export async function createSession(): Promise<SessionItem> {
  const res = await request<ApiResponse<SessionItem>>(`${API_PREFIX}/sessions`, {
    method: 'POST',
  });

  if (!res.success || !res.data?.id) {
    throw new Error(res.message || '创建会话失败');
  }

  return res.data;
}

export interface SessionMessage {
  id: string;
  session_id: string;
  pi_entry_id: string | null;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

/**
 * 查询指定会话的历史消息。
 * @param session_id 当前选中的会话 ID。
 * @returns 按创建时间从早到晚排列的消息列表。
 */
export async function getSessionMessages(session_id: string): Promise<SessionMessage[]> {
  const res = await request<ApiResponse<SessionMessage[]>>(
    `${API_PREFIX}/sessions/${encodeURIComponent(session_id)}/messages`,
  );

  if (!res.success || !Array.isArray(res.data)) {
    throw new Error(res.message || '查询会话消息失败');
  }

  return res.data;
}

/**
 * 永久删除指定聊天。其他标签页已删除时，也可以安全地移除本地记录。
 * @param session_id 要删除的会话 ID。
 * @throws 任务未结束或删除失败时抛出可展示的说明。
 */
export async function deleteSession(session_id: string): Promise<void> {
  const response = await request<ApiResponse<null>>(`${API_PREFIX}/sessions/${encodeURIComponent(session_id)}`, {
    method: 'DELETE',
    getResponse: true,
    validateStatus: (status) => [204, 404, 409].includes(status),
  });
  if (response.status === 204 || (response.status === 404 && response.data?.message === '会话不存在')) return;
  throw new Error(response.status === 409 ? response.data.message : '删除失败，请稍后再试');
}
