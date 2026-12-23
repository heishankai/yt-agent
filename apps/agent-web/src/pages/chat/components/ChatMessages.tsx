import { useRef } from 'react';
import { XMarkdown } from '@ant-design/x-markdown';
import '@ant-design/x-markdown/themes/light.css';
import ChatNavigation from './ChatNavigation';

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

  return (
    <MessageArea>
      <MessageList
        ref={listRef}
        aria-label="聊天记录"
        aria-busy={chat.loadingMessages}
        tabIndex={0}
        items={chat.messages}
        roles={({ role, key }) => {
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
          const streaming = chat.streaming_key !== undefined && key === chat.streaming_key;

          return {
            placement: 'start',
            variant: 'borderless',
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
      <ChatNavigation listRef={listRef} messages={chat.messages} />
    </MessageArea>
  );
};

export default ChatMessages;
