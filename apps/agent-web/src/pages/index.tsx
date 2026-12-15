import { useState } from 'react';
import { useRequest } from 'ahooks';
import { getHealth } from '@/services/health';
import { getChats, type Chat } from '@/services/sessions';
import { PromptJob, SessionList } from '@/components';
import './index.css';

/**
 * 读取本标签页中该会话尚待确认的任务，供刷新后继续查询。
 * @param session_id 当前会话 ID。
 * @returns 按提交顺序排列的任务 ID。
 */
function pendingJobs(session_id: string): string[] {
  const key = `yt-agent.pending-jobs.${session_id}`;
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === 'string');
  } catch {
    // 忽略损坏的本地记录，聊天历史仍从 API 读取。
  }
  return [];
}

export default function HomePage() {
  const { data: response, loading, error } = useRequest(getHealth);
  const chats = useRequest(getChats);
  const [selected, setSelected] = useState<Chat | null | undefined>();
  const [jobs, setJobs] = useState<Record<string, string[]>>({});
  const items = chats.data ?? [];
  const savedChat = sessionStorage.getItem('yt-agent.current-chat');
  const resolvingChat = selected === undefined && savedChat !== 'new' && !chats.data;
  let current = selected ?? null;
  if (selected === undefined && savedChat !== 'new') {
    current = items.find((chat) => chat.session_id === savedChat) ?? items[0] ?? null;
  }

  /**
   * 切换当前对话并记住本标签页上次打开的位置。
   * @param chat 选中的聊天，空值表示开始新聊天。
   * @returns 无返回值。
   */
  function open(chat: Chat | null) {
    setSelected(chat);
    sessionStorage.setItem('yt-agent.current-chat', chat?.session_id ?? 'new');
  }

  let status = '正在连接后端…';
  if (error) status = '连接后端失败';
  else if (!loading) status = response?.success && response.data?.status === 'ok' ? '后端已连接' : '后端状态异常';

  return (
    <main className="workspace">
      <aside>
        <h1>YT Agent 工作台</h1>
        <SessionList chats={items} current={current?.session_id} onSelect={open} onCreate={() => open(null)} />
        {chats.error && (
          <>
            <p role="alert">加载最近聊天失败：{chats.error.message}</p>
            <button type="button" disabled={chats.loading} onClick={chats.refresh}>
              重新加载最近聊天
            </button>
          </>
        )}
        <p role="status">{status}</p>
      </aside>
      <article>
        {resolvingChat ? (
          chats.loading && <p>正在加载聊天…</p>
        ) : (
          <PromptJob
            key={current?.session_id ?? 'draft'}
            chat={current}
            job_ids={current ? (jobs[current.session_id] ?? pendingJobs(current.session_id)) : []}
            onSettled={(session_id, id) => {
              const key = `yt-agent.pending-jobs.${session_id}`;
              const stored = pendingJobs(session_id);
              const pending = stored.filter((job_id) => job_id !== id);
              if (pending.length) sessionStorage.setItem(key, JSON.stringify(pending));
              else sessionStorage.removeItem(key);
              setJobs((previous) => {
                const visible = previous[session_id] ?? stored;
                // 最近一次的结束状态继续显示，下一次刷新只恢复进行中的任务。
                const keep = visible.filter((job_id) => pending.includes(job_id) || job_id === visible.at(-1));
                return { ...previous, [session_id]: keep };
              });
            }}
            onSubmit={(chat, id) => {
              const ids = [...new Set([...pendingJobs(chat.session_id), id])];
              sessionStorage.setItem(`yt-agent.pending-jobs.${chat.session_id}`, JSON.stringify(ids));
              setJobs((previous) => ({ ...previous, [chat.session_id]: ids }));
              if (!current) open(chat);
              chats.refresh();
            }}
          />
        )}
      </article>
    </main>
  );
}
