import { Layout, Typography, Flex } from 'antd';
import ChatSider from './components/ChatSider';
import ChatWelcome from './components/ChatWelcome';
import ChatSender from './components/ChatSender';
import ChatMessages from './components/ChatMessages';

// hooks
import { useChat } from '@/hooks';

// styled
import { WorkspaceLayout } from '@/styles/WorkspaceLayout';
import { HeaderStyled } from './styled';

const { Content } = Layout;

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
            <Flex vertical gap={16} style={{ height: '100%', paddingBottom: 24 }}>
              <ChatMessages key={chat.session_id} chat={chat} />
              <Flex vertical style={{ width: 'min(800px, 100% - 48px)', alignSelf: 'center' }}>
                {sender}
              </Flex>
            </Flex>
          ) : (
            <ChatWelcome chat={chat}>{sender}</ChatWelcome>
          )}
        </Content>
      </Layout>
    </WorkspaceLayout>
  );
};

export default ChatPage;
