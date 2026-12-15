import type { Chat } from '@/services/sessions';

interface SessionListProps {
  chats: Chat[];
  current?: string | undefined;
  onSelect: (chat: Chat) => void;
  onCreate: () => void;
}

/**
 * 展示可直接打开的对话。
 * @param props 当前聊天和导航操作。
 * @returns 最近聊天列表。
 */
export default function SessionList({ chats, current, onSelect, onCreate }: SessionListProps) {
  return (
    <nav aria-label="最近聊天">
      <button type="button" onClick={onCreate}>
        新聊天
      </button>
      <h2>最近聊天</h2>
      <ul>
        {chats.map((chat) => (
          <li key={chat.session_id}>
            <button type="button" aria-pressed={current === chat.session_id} onClick={() => onSelect(chat)}>
              {chat.title}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
