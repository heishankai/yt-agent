import { useState } from 'react';
import { useReactive, useRequest, useUnmount } from 'ahooks';
import { message } from 'antd';
import { createSession, getChats } from '@/services/sessions';
import { submitPromptJob } from '@/services/jobs';
import { readMessages, watchReply, type ChatMessage } from '@/services/chat';

interface Chat {
  draft: string; // 输入草稿
  messages: ChatMessage[]; // 消息列表
  run?: AbortController; // 当前任务的接收控制器
  streaming_key?: string; // 正在输出的助手消息 ID
}

/**
 * 管理聊天状态，切换会话时保留草稿和正在接收的回复。
 */
export default function useChat() {
  const [session_id, setSessionId] = useState('');
  const recent = useRequest(getChats);
  const chats = useReactive<Record<string, Chat>>({ '': { draft: '', messages: [] } });
  const chat = chats[session_id];

  useUnmount(() => Object.values(chats).forEach((item) => item.run?.abort()));

  const history = useRequest(readMessages, {
    manual: true,
    onSuccess(messages, [id]) {
      chats[id] = { draft: chats[id]?.draft ?? '', messages };
    },
  });

  /**
   * 打开会话。正在生成的消息由当前连接维护。
   */
  function handleSelect(id: string) {
    history.cancel();
    setSessionId(id);
    if (id && !chats[id]?.run) history.run(id);
  }

  /**
   * 清理已删除会话的草稿和历史，保留其他会话的请求与选中状态。
   * @param id 已删除的会话 ID。
   */
  function handleDeleted(id: string) {
    if (session_id === id) handleSelect('');
    delete chats[id];
    recent.mutate((items) => items?.filter((item) => item.session_id !== id));
    // 最近聊天只显示前 20 条，删除后补齐下一条。
    recent.refresh();
  }

  /**
   * 首次发送时创建会话，收到完整回复后同步数据库记录。
   */
  async function handleSubmit(value: string) {
    const prompt = value.trim();
    if (!prompt || !chat || chat.run || history.loading) return;

    const controller = new AbortController();
    const { signal } = controller;
    chat.run = controller;
    chat.draft = '';

    let submitted = false;
    const base = chat.messages;
    const user = { key: crypto.randomUUID(), role: 'user' as const, content: prompt };
    const key = crypto.randomUUID();
    chat.streaming_key = key;
    chat.messages = [...base, user];

    try {
      let id = session_id;
      if (!id) {
        id = (await createSession()).id;
        signal.throwIfAborted();
        chats[id] = chat;
        chats[''] = { draft: '', messages: [] };
        setSessionId((selected) => selected || id);
      }

      const res = await submitPromptJob(id, prompt);
      if (!res.success || !res.data?.job_id) throw new Error(res.message || '提交失败');
      submitted = true;
      signal.throwIfAborted();
      if (!base.length) recent.refresh();

      await watchReply(id, res.data.job_id, signal, (content) => {
        chat.messages = content ? [...base, user, { key, role: 'assistant', content }] : [...base, user];
      });

      signal.throwIfAborted();
      const messages = await readMessages(id);
      if (!signal.aborted) chat.messages = messages;
    } catch (error) {
      if (!submitted) {
        chat.messages = base;
        chat.draft ||= prompt;
      }
      if (!signal.aborted) message.error(error instanceof Error ? error.message : '发送失败');
    } finally {
      if (chat.run === controller) {
        chat.run = undefined;
        chat.streaming_key = undefined;
      }
    }
  }

  // 新会话的标题尚未返回时，先展示首条提问。
  const title = recent.data?.find((item) => item.session_id === session_id)?.title || chat?.messages[0]?.content;

  return {
    session_id,
    title: session_id ? title || '新会话' : '',
    recent,
    handleSelect,
    handleDeleted,
    isRunning: (id: string) => Boolean(chats[id]?.run),
    handleSubmit,
    prompt: chat?.draft ?? '',
    messages: chat?.messages ?? [],
    streaming_key: chat?.streaming_key,
    loading: Boolean(chat?.run),
    loadingMessages: history.loading,
    error: history.params[0] === session_id ? history.error?.message : undefined,
    setPrompt: (value: string) => {
      if (chat) chat.draft = value;
    },
    handleCancel: () => chat?.run?.abort(),
    reloadMessages: () => handleSelect(session_id),
  };
}
