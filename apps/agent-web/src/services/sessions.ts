import { request } from '@umijs/max';
import { API_PREFIX } from '@yt-agent/constants';
import type {
  ApiResponse,
  PersonalMemory,
  ChatModel,
  ModelProvider,
  MessageAttachment,
  TurnExecution,
  TurnUsage,
} from '@yt-agent/types';

export async function getChatModels(): Promise<ChatModel[]> {
  const res = await request<ApiResponse<ChatModel[]>>(`${API_PREFIX}/sessions/models`);
  return res.data ?? [];
}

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
  if (!Array.isArray(res.data)) throw new Error('查询聊天失败');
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

  if (!res.data?.id) throw new Error('创建会话失败');

  return res.data;
}

export interface SessionMessage {
  usage?: TurnUsage | null;
  execution?: TurnExecution | null;
  reference_name?: string | null;
  attachments?: MessageAttachment[];
  id: string;
  run?: { job_id: string; stopping: boolean; provider: ModelProvider };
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
    // 切换会话时会取消旧请求的回调，只由仍在查看该会话的调用方提示。
    { skipErrorHandler: true },
  );

  if (!Array.isArray(res.data)) throw new Error('查询会话消息失败');

  return res.data;
}

/**
 * 永久删除指定聊天，重复删除同样成功。
 * @param session_id 要删除的会话 ID。
 */
export function deleteSession(session_id: string) {
  return request<void>(`${API_PREFIX}/sessions/${encodeURIComponent(session_id)}`, {
    method: 'DELETE',
  });
}

export async function getMemories() {
  const res = await request<ApiResponse<PersonalMemory[]>>(`${API_PREFIX}/sessions/memories`);
  return res.data ?? [];
}

export function deleteMemory(id: string) {
  return request<void>(`${API_PREFIX}/sessions/memories/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function undoMemory(session_id: string, message_id: string) {
  return request<void>(
    `${API_PREFIX}/sessions/${encodeURIComponent(session_id)}/messages/${encodeURIComponent(message_id)}/memory/undo`,
    { method: 'POST' },
  );
}
