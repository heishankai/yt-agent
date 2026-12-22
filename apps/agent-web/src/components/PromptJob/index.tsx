import { useRef, useState, type KeyboardEvent } from 'react';
import { useRequest } from 'ahooks';
import { submitPromptJob } from '@/services/jobs';

import JobResult from '../JobResult';
import { createSession, getSessionMessages, type Chat } from '@/services/sessions';

interface ChatProps {
  chat: Chat | null;
  job_ids: string[];
  onSettled: (session_id: string, id: string) => void;
  onSubmit: (chat: Chat, id: string) => void;
}

/**
 * 展示当前聊天并提交下一条提问。
 * @param props 当前对话及其任务操作。
 * @returns 聊天记录和输入框。
 */
export default function PromptJob({ chat, job_ids, onSettled, onSubmit }: ChatProps) {
  const draftSession = useRef<Chat | null>(null);
  const submitting = useRef(false);
  const draftKey = `yt-agent.draft.${chat?.session_id ?? 'new'}`;
  const [prompt, setPrompt] = useState(() => sessionStorage.getItem(draftKey) ?? '');

  function updatePrompt(value: string) {
    setPrompt(value);
    if (value) sessionStorage.setItem(draftKey, value);
    else sessionStorage.removeItem(draftKey);
  }

  const {
    data: messages,
    loading: loadingMessages,
    error: messagesError,
    refresh: refreshMessages,
    refreshAsync: refreshMessagesAsync,
  } = useRequest(() => getSessionMessages(chat!.session_id), { ready: !!chat });

  const { runAsync, loading, error } = useRequest(
    async (text: string) => {
      let target = chat ?? draftSession.current;
      if (!target) {
        const session = await createSession();
        target = { session_id: session.id, title: text.slice(0, 28) };
        draftSession.current = target;
      }
      const response = await submitPromptJob(target.session_id, text);
      if (!response.success || !response.data?.job_id) {
        throw new Error(response.message || '提交模型任务失败');
      }
      updatePrompt('');
      onSubmit(target, response.data.job_id);
    },
    {
      manual: true,
      onSuccess: () => {
        if (chat) refreshMessages();
      },
    },
  );

  /**
   * 提交当前输入，并在接口响应前拦住重复的发送操作。
   * @returns 本次提交结束后完成。
   */
  async function send() {
    const text = prompt.trim();
    if (!text || submitting.current) return;
    submitting.current = true;
    try {
      await runAsync(text);
    } catch {
      // useRequest 会把提交错误传给下方的提示，保留输入供用户重试。
    } finally {
      submitting.current = false;
    }
  }

  /**
   * 处理输入框中的回车，保留输入法确认和组合键的默认行为。
   * @param event 输入框键盘事件。
   * @returns 无返回值。
   */
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat) void send();
  }

  return (
    <section>
      <section aria-label="聊天记录">
        <h2>聊天记录</h2>

        {loadingMessages && !messages && <p>正在加载聊天记录…</p>}
        {messagesError && (
          <>
            <p role="alert">加载聊天记录失败：{messagesError.message}</p>
            <button type="button" disabled={loadingMessages} onClick={refreshMessages}>
              重新加载聊天记录
            </button>
          </>
        )}
        {!messagesError && messages?.length === 0 && <p>暂无消息</p>}

        {!!messages?.length && (
          <ol>
            {messages.map((message) => (
              <li key={message.id}>
                <strong>{message.role === 'user' ? '你' : '助手'}</strong>
                <p style={{ whiteSpace: 'pre-wrap' }}>{message.content}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
      {chat &&
        job_ids.map((job_id) => (
          <JobResult
            key={job_id}
            session_id={chat.session_id}
            job_id={job_id}
            onSettled={() => onSettled(chat.session_id, job_id)}
            onCompleted={refreshMessagesAsync}
          />
        ))}
      <textarea
        id="model-prompt"
        aria-label="你的问题"
        rows={3}
        placeholder="回车发送，Shift + 回车换行"
        readOnly={loading}
        onKeyDown={handleKeyDown}
        value={prompt}
        onChange={(event) => updatePrompt(event.target.value)}
      />

      <button type="button" disabled={loading || !prompt.trim()} onClick={send}>
        {loading ? '正在提交…' : '发送给模型'}
      </button>

      {error && <p role="alert">提交失败：{error.message}</p>}
    </section>
  );
}
