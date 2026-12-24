import { lazy, Suspense, useRef } from 'react';
import { Alert } from 'antd';
import ChatNavigation from './ChatNavigation';
import ChatThinking from './ChatThinking';

// type
import type { MessageListRef, useChat } from '@/hooks';

// styled
import { MessageArea, MessageList } from '../styled';

const ChatMarkdown = lazy(() => import('./ChatMarkdown'));

function AssistantReply({ content, streaming }: { content: string; streaming: boolean }) {
  if (!content) return null;
  return (
    <Alert.ErrorBoundary title="富文本渲染失败，已显示回复原文" description={content}>
      <Suspense fallback={content}>
        <ChatMarkdown content={content} streaming={streaming} />
      </Suspense>
    </Alert.ErrorBoundary>
  );
}

interface ChatMessagesProps {
  chat: ReturnType<typeof useChat>;
}

const ChatMessages = ({ chat }: ChatMessagesProps) => {
  const listRef = useRef<MessageListRef>(null);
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
        items={items}
        role={{
          user: ({ key }) => ({
            'data-question': key,
            placement: 'end',
            shape: 'round',
          }),
          assistant: ({ key, content }) => {
            const streaming = streaming_key !== undefined && key === streaming_key;
            const tools = streaming ? chat.tools : undefined;

            return {
              placement: 'start',
              variant: 'borderless',
              styles: { root: { paddingInlineEnd: 0 }, body: { width: '100%' } },
              loading: streaming && !tools?.length && !content.trim(),
              loadingRender: () => <ChatThinking />,
              header: tools?.length ? <ChatThinking tools={tools} /> : null,
              contentRender: (text: string) => <AssistantReply content={text} streaming={streaming} />,
            };
          },
        }}
      />
      <ChatNavigation listRef={listRef} messages={items} />
    </MessageArea>
  );
};

export default ChatMessages;
