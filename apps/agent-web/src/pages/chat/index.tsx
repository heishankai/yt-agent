import { lazy, Suspense, useRef, useState } from 'react';
import { useSize } from 'ahooks';
import type { PreviewFile } from './preview';
import { Layout, Typography, Flex, Drawer, Splitter, Spin } from 'antd';
import ChatSider from './components/ChatSider';
import ChatWelcome from './components/ChatWelcome';
import ChatPlan from './components/ChatPlan';
import ChatSender from './components/ChatSender';
import ChatMessages from './components/ChatMessages';

// hooks
import { useChat } from '@/hooks';

// styled
import { WorkspaceLayout } from '@/styles/WorkspaceLayout';
import { HeaderStyled } from './styled';

const { Content } = Layout;

const FilePreview = lazy(() => import('./preview'));

function Conversation({ chat }: { chat: ReturnType<typeof useChat> }) {
  const [file, open] = useState<PreviewFile>();
  const container = useRef<HTMLDivElement>(null);
  const compact = (useSize(container)?.width ?? 0) < 820;
  const close = () => open(undefined);
  const preview = file && (
    <Suspense fallback={<Spin fullscreen />}>
      <FilePreview
        key={file.src}
        file={file}
        close={close}
        onEdit={() => {
          if (file.id) chat.setReference({ id: file.id, name: file.name });
          if (compact) close();
        }}
      />
    </Suspense>
  );

  return (
    <Flex ref={container} style={{ height: '100%' }}>
      <Splitter>
        <Splitter.Panel min={preview && !compact ? 380 : 0}>
          <Flex vertical gap={16} style={{ height: '100%', paddingBottom: 24 }}>
            <ChatMessages chat={chat} onPreview={open} />
            <Flex vertical style={{ width: 'min(800px, 100% - 48px)', alignSelf: 'center' }}>
              {!!chat.plan?.length && <ChatPlan key={chat.streaming_key} plan={chat.plan} />}
              <ChatSender chat={chat} />
            </Flex>
          </Flex>
        </Splitter.Panel>
        {preview && !compact && (
          <Splitter.Panel min={400} defaultSize="50%">
            {preview}
          </Splitter.Panel>
        )}
      </Splitter>
      {compact && (
        <Drawer open={!!file} onClose={close} closable={false} size="100%" styles={{ body: { padding: 0 } }}>
          {preview}
        </Drawer>
      )}
    </Flex>
  );
}

const ChatPage = () => {
  const chat = useChat();
  const showMessages = Boolean(chat.session_id || chat.loading);

  // 欢迎页面和聊天页面共用输入框。
  const sender = <ChatSender chat={chat} />;

  return (
    <WorkspaceLayout>
      {/* 侧边消息列表 */}
      <ChatSider chat={chat} />
      <Layout
        style={{
          background: '#fff',
          minWidth: 0,
        }}
      >
        {chat.title && (
          <HeaderStyled>
            <Typography.Title level={1} ellipsis title={chat.title}>
              {chat.title}
            </Typography.Title>
          </HeaderStyled>
        )}
        <Content
          style={{
            minHeight: 0,
            // 欢迎页在小窗口内可滚动，进入聊天后只滚动消息列表。
            overflow: showMessages ? 'clip' : 'auto',
            overscrollBehaviorY: 'none',
          }}
        >
          {showMessages ? (
            <Conversation key={chat.session_id} chat={chat} />
          ) : (
            <ChatWelcome chat={chat}>{sender}</ChatWelcome>
          )}
        </Content>
      </Layout>
    </WorkspaceLayout>
  );
};

export default ChatPage;
