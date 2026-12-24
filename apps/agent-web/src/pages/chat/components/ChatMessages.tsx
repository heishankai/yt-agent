import { useRef } from 'react';
import { XMarkdown } from '@ant-design/x-markdown';
import '@ant-design/x-markdown/themes/light.css';
import ChatNavigation from './ChatNavigation';
import ChatThinking from './ChatThinking';

// type
import type { MessageListRef, useChat } from '@/hooks';

// styled
import { MessageArea, MessageList } from '../styled';

interface ChatMessagesProps {
  chat: ReturnType<typeof useChat>;
}

const ChatMessages = ({ chat }: ChatMessagesProps) => {
  const listRef = useRef<MessageListRef>(null);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const { messages, streaming_key } = chat;

  // 首段回复到达前，沿用本轮助手消息的 key，仅在界面上占位。
  const items =
    streaming_key && !chat.stopping && messages.at(-1)?.role === 'user'
      ? [...messages, { key: streaming_key, role: 'assistant' as const, content: '' }]
      : messages;

  return (
    <MessageArea>
      <MessageList
        ref={listRef}
        aria-label="聊天记录"
        aria-busy={chat.loadingMessages}
        tabIndex={0}
        items={items}
        roles={({ role, key, content }) => {
          // 用户消息保留原始文本格式。
          if (role === 'user') {
            return {
              'data-question': key,
              placement: 'end',
              shape: 'round',
              styles: {
                content: { whiteSpace: 'pre-wrap' },
              },
            };
          }

          // 助手消息使用 Markdown 渲染。
          const streaming = streaming_key !== undefined && key === streaming_key;

          return {
            placement: 'start',
            variant: 'borderless',
            loading: streaming && !content.trim(),
            loadingRender: () => <ChatThinking />,
            messageRender: (content: string) => (
              <XMarkdown
                className="x-markdown-light"
                content={content}
                streaming={
                  streaming && reducedMotion
                    ? { hasNextChunk: true, incremental: true, incompleteMarkdown: 'complete' }
                    : streaming
                }
              />
            ),
          };
        }}
      />
      <ChatNavigation listRef={listRef} messages={items} />
    </MessageArea>
  );
};

export default ChatMessages;
