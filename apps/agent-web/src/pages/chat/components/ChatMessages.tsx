import { useRef, type ComponentRef } from 'react';
import { Bubble } from '@ant-design/x';
import { XMarkdown } from '@ant-design/x-markdown';

import type { ChatMessage } from '@/services/chat';
import ChatNavigation from './ChatNavigation';
import { MessageArea, MessageList } from './ChatMessages.styles';
import '@ant-design/x-markdown/themes/light.css';

/**
 * 聊天消息列表属性。
 */
interface ChatMessagesProps {
  // 当前会话的消息列表。
  messages: ChatMessage[];

  // 正在流式回复的消息 ID。
  streaming_key?: string;
}

/**
 * 展示当前会话的用户消息和助手回复。
 * @param props 聊天消息列表及流式回复状态。
 * @returns 聊天记录。
 */
export default function ChatMessages({ messages, streaming_key }: ChatMessagesProps) {
  const listRef = useRef<ComponentRef<typeof Bubble.List>>(null);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return (
    <MessageArea>
      <MessageList
        ref={listRef}
        aria-label="聊天记录"
        tabIndex={0}
        items={messages}
        autoScroll={false}
        roles={({ role, key }) => {
          // 用户消息保留原始文本格式。
          if (role === 'user') {
            return {
              'data-question': key,
              placement: 'end',
              variant: 'filled',
              shape: 'round',
              styles: {
                content: {
                  whiteSpace: 'pre-wrap',
                },
              },
            };
          }

          // 助手消息使用 Markdown 渲染。
          const streaming = streaming_key !== undefined && key === streaming_key;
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
      <ChatNavigation listRef={listRef} messages={messages} />
    </MessageArea>
  );
}
