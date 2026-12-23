import { useState } from 'react';
import { Button, Flex, Layout, Spin, Typography } from 'antd';
import styled from 'styled-components';
import { MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';

// hooks
import { useChat } from '@/hooks';
import { WorkspaceLayout } from '@/styles/WorkspaceLayout';

// components
import ChatSidebar from './components/ChatSidebar';
import ChatWelcome from './components/ChatWelcome';
import ChatSender from './components/ChatSender';
import ChatMessages from './components/ChatMessages';

const { Sider, Content } = Layout;

const ChatHeader = styled(Layout.Header)`
  display: flex;
  align-items: center;
  gap: 8px;
  height: 56px;
  padding-inline: 16px;
  background: #fff;

  &:has(h1) {
    border-bottom: 1px solid #f0f0f0;
  }

  h1.ant-typography {
    min-width: 0;
    margin: 0;
    font-size: 18px;
  }
`;

/**
 * Agent 聊天工作台。
 * @returns 聊天页面。
 */
export default function ChatPage() {
  // 侧边栏折叠状态。
  const [collapsed, setCollapsed] = useState(false);

  // 聊天业务逻辑及会话状态。
  const chat = useChat();

  // 欢迎页面和聊天页面共用输入框。
  const sender = (
    <ChatSender
      value={chat.prompt}
      loading={chat.loading}
      onChange={chat.setPrompt}
      onSubmit={chat.handleSubmit}
      onCancel={chat.handleCancel}
    />
  );

  return (
    <WorkspaceLayout>
      {/* 左侧导航 */}
      <Sider
        theme="light"
        width={280}
        collapsedWidth={72}
        trigger={null}
        collapsible
        collapsed={collapsed}
        style={{
          background: '#f7f7f7',
          borderInlineEnd: '1px solid #eee',
        }}
      >
        <ChatSidebar
          collapsed={collapsed}
          session_id={chat.session_id}
          recent={chat.recent}
          onSelect={chat.handleSelect}
          isRunning={chat.isRunning}
          onDeleted={chat.handleDeleted}
        />
      </Sider>

      {/* 右侧工作区 */}
      <Layout
        style={{
          background: '#fff',
          minWidth: 0,
        }}
      >
        {/* 顶部操作栏 */}
        <ChatHeader>
          <Button
            type="text"
            size="large"
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => setCollapsed((prev) => !prev)}
          />
          {chat.title && (
            <Typography.Title level={1} ellipsis title={chat.title}>
              {chat.title}
            </Typography.Title>
          )}
        </ChatHeader>

        {/* 聊天区域 */}
        <Content
          style={{
            minHeight: 0,
            // 欢迎页在小窗口内可滚动，进入聊天后只滚动消息列表。
            overflow: chat.session_id ? 'clip' : 'auto',
            overscrollBehaviorY: 'none',
          }}
        >
          {chat.session_id ? (
            <Flex vertical gap={16} style={{ height: '100%', paddingBottom: 24 }}>
              {!chat.loadingMessages && !chat.error ? (
                <>
                  <ChatMessages key={chat.session_id} messages={chat.messages} streaming_key={chat.streaming_key} />

                  <Flex vertical style={{ width: 'min(800px, 100% - 48px)', alignSelf: 'center' }}>
                    {sender}
                  </Flex>
                </>
              ) : (
                <Flex align="center" justify="center" style={{ flex: 1 }}>
                  {chat.loadingMessages ? <Spin /> : <Button onClick={chat.reloadMessages}>重新加载聊天记录</Button>}
                </Flex>
              )}
            </Flex>
          ) : (
            <ChatWelcome onSelect={chat.setPrompt}>{sender}</ChatWelcome>
          )}
        </Content>
      </Layout>
    </WorkspaceLayout>
  );
}
