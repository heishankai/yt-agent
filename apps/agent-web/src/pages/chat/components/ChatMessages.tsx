import { memo, lazy, Suspense, useEffect, useState, useRef } from 'react';
import { Alert, Flex, Tag, Button } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { FileCard } from '@ant-design/x';
import type { PreviewFile } from '../preview';
import type { ChatMessage } from '@/services/chat';
import { MemoryNotice } from './ChatMemory';
import ChatNavigation from './ChatNavigation';
import ChatThinking, { CompactionNotice } from './ChatThinking';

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

/** 仅为屏幕上的本地预览创建临时 URL，切换会话或换成服务端地址后释放。 */
function LocalFiles({ files }: { files: NonNullable<ChatMessage['attachments']> }) {
  const [items, setItems] = useState<{ key: number; name: string; src: string | undefined }[]>([]);
  useEffect(() => {
    const urls: string[] = [];
    setItems(
      files.map(({ src, ...file }) => {
        if (!src || typeof src === 'string') return { ...file, src };
        const url = URL.createObjectURL(src);
        urls.push(url);
        return { ...file, src: url };
      }),
    );
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);
  return <FileCard.List items={items} overflow="wrap" />;
}

/** 始终链接同源附件接口，点击时才校验归属并签发短期下载地址。 */
const MessageFiles = memo(function MessageFiles({
  files,
  onPreview,
}: {
  files: NonNullable<ChatMessage['attachments']>;
  onPreview: ChatMessagesProps['onPreview'];
}) {
  if (typeof files[0]?.src !== 'string') return <LocalFiles files={files} />;
  return (
    <Flex wrap gap="small">
      {files.map(
        ({ key, name, byte, src, id }) =>
          typeof src === 'string' && (
            <FileCard
              key={key}
              type="file"
              name={name}
              byte={byte}
              description={({ size }) => (
                <Flex align="center" gap="small">
                  {size}
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0 }}
                    aria-label={`预览 ${name}`}
                    onClick={() => onPreview({ id, name, byte, src })}
                  >
                    预览
                  </Button>
                  <a href={src} referrerPolicy="no-referrer" aria-label={`下载 ${name}`} title={name}>
                    <DownloadOutlined /> 下载
                  </a>
                </Flex>
              )}
            />
          ),
      )}
    </Flex>
  );
});

interface ChatMessagesProps {
  onPreview: (file: PreviewFile) => void;
  chat: ReturnType<typeof useChat>;
}

const ChatMessages = ({ chat, onPreview }: ChatMessagesProps) => {
  const listRef = useRef<MessageListRef>(null);
  const { messages, streaming_key } = chat;

  // 首段回复到达前，沿用本轮助手消息的 key，仅在界面上占位。
  const items: ChatMessage[] =
    streaming_key && !chat.stopping && messages.at(-1)?.role === 'user'
      ? [...messages, { key: streaming_key, role: 'assistant' as const, content: '' }]
      : messages;

  return (
    <MessageArea>
      <MessageList
        ref={listRef}
        aria-label="聊天记录"
        aria-busy={chat.loadingMessages}
        items={items.map(({ attachments, reference_name, execution, ...item }) => {
          if (item.role === 'user') {
            if (!attachments?.length && !reference_name) return item;
            return {
              ...item,
              header: (
                <Flex vertical align="end" gap="small">
                  {reference_name && <Tag>基于 {reference_name} 修改</Tag>}
                  {attachments?.length ? <MessageFiles files={attachments} onPreview={onPreview} /> : null}
                </Flex>
              ),
            };
          }
          const progress = item.key === streaming_key ? chat : execution;
          const { tools, compaction } = progress ?? {};
          return {
            ...item,
            header:
              tools?.length || execution?.plan?.length ? <ChatThinking tools={tools} execution={execution} /> : null,
            footer:
              compaction || execution?.memory_event || attachments?.length ? (
                <Flex vertical gap="small" style={compaction ? { width: '100%' } : undefined}>
                  {attachments?.length ? <MessageFiles files={attachments} onPreview={onPreview} /> : null}
                  {execution?.memory_event && (
                    <MemoryNotice
                      key={item.key}
                      event={execution.memory_event}
                      onAction={() => chat.handleMemory(item.key)}
                    />
                  )}
                  {compaction && <CompactionNotice status={compaction} />}
                </Flex>
              ) : null,
          };
        })}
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
              loading: streaming && !chat.compaction && !tools?.length && !content.trim(),
              loadingRender: () => <ChatThinking />,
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
