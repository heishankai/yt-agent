import { MemoryButton } from './ChatMemory';
import { useState } from 'react';
import { Button, Flex, Typography, Menu, Avatar, Space, Spin, theme, Popconfirm } from 'antd';
import { Conversations, type ConversationsProps } from '@ant-design/x';
import { useRequest } from 'ahooks';
import {
  RobotOutlined,
  PlusCircleOutlined,
  ReadOutlined,
  AppstoreOutlined,
  MenuUnfoldOutlined,
  MenuFoldOutlined,
  BellOutlined,
  DeleteOutlined,
  UserOutlined,
} from '@ant-design/icons';

// type
import type { useChat } from '@/hooks';
import type { MenuProps } from 'antd';

// service
import { deleteSession } from '@/services/sessions';

// styled
import { SiderStyled, SiderFooterStyled } from '../styled';

// 功能导航。
const menuItems: MenuProps['items'] = [
  {
    key: 'new',
    label: '新建聊天',
    icon: <PlusCircleOutlined />,
  },
  {
    key: 'knowledge',
    label: '知识库',
    icon: <ReadOutlined />,
    disabled: true,
  },
  {
    key: 'discover',
    label: '发现',
    icon: <AppstoreOutlined />,
    disabled: true,
  },
];

interface ChatSiderProps {
  chat: ReturnType<typeof useChat>;
}

const ChatSider = ({ chat }: ChatSiderProps) => {
  const { token } = theme.useToken();
  // 侧边栏折叠状态。
  const [collapsed, setCollapsed] = useState(false);

  // 聊天列表
  const { data: chats = [], loading, error } = chat.recent;

  // 待删除的会话 ID。
  const [deleteId, setDeleteId] = useState<string>();

  // 删除会话。
  const { run: handleDelete, loading: deleting } = useRequest(deleteSession, {
    manual: true,
    onSuccess: (_, [id]) => chat.handleDeleted(id),
  });

  const conversationMenu: ConversationsProps['menu'] = ({ key: id, label }) => {
    const disabled = deleting || chat.isRunning(id);

    return {
      // 菜单选中后会收起，确认气泡挂在会话行的更多按钮上。
      trigger: (_, { originNode }) => {
        if (deleteId !== id) return originNode;

        return (
          <Popconfirm
            open
            title="确认删除吗？"
            description={<>聊天「{label}」及全部消息将被永久删除，无法恢复。</>}
            okText="删除"
            okButtonProps={{ danger: true, disabled }}
            onConfirm={() => handleDelete(id)}
            onOpenChange={(open) => {
              if (!open) setDeleteId(undefined);
            }}
          >
            {originNode}
          </Popconfirm>
        );
      },
      items: [
        {
          key: 'delete',
          label: '删除',
          icon: <DeleteOutlined />,
          danger: true,
          disabled,
          onClick: () => setDeleteId(id),
        },
      ],
    };
  };

  return (
    <SiderStyled
      width={280}
      collapsedWidth={72}
      breakpoint="xs"
      trigger={null}
      collapsible
      collapsed={collapsed}
      onCollapse={setCollapsed}
    >
      {/* 标题栏 */}
      <Flex
        align="center"
        justify="flex-end"
        gap={8}
        style={{ height: 56, paddingInlineEnd: collapsed ? 20 : 12, flexShrink: 0 }}
      >
        <Flex
          hidden={collapsed}
          align="center"
          gap={8}
          style={{ flex: 1, marginInlineStart: 20, overflow: 'hidden', color: '#0958d9' }}
        >
          <RobotOutlined style={{ fontSize: 22 }} />
          <Typography.Title level={5} style={{ margin: 0, whiteSpace: 'nowrap' }}>
            YT Agent
          </Typography.Title>
        </Flex>

        <Button
          aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
          aria-expanded={!collapsed}
          style={{ flexShrink: 0 }}
          type="text"
          icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          onClick={() => setCollapsed(!collapsed)}
        />
      </Flex>

      {/* 扩展栏 */}
      <Menu
        items={menuItems}
        style={{ paddingInline: 8, background: 'transparent', borderInlineEnd: 0 }}
        selectedKeys={chat.session_id ? [] : ['new']}
        onClick={({ key }) => {
          if (key === 'new') chat.handleSelect('');
        }}
      />

      <Spin spinning={loading}>
        {!collapsed && !loading && !error && (
          <Typography.Text type="secondary" style={{ padding: '16px 20px 6px', fontSize: 12 }}>
            {chats.length ? '最近聊天' : '暂无聊天记录'}
          </Typography.Text>
        )}
        <Conversations
          aria-label="最近聊天"
          hidden={collapsed}
          items={chats.map(({ session_id, title }) => ({
            key: session_id,
            label: title || '新会话',
          }))}
          activeKey={chat.session_id}
          onActiveChange={chat.handleSelect}
          menu={conversationMenu}
        />
      </Spin>

      {/* 底部 */}
      <SiderFooterStyled
        role="group"
        aria-label="用户信息"
        align="center"
        justify={collapsed ? 'center' : 'space-between'}
        $borderColor={token.colorBorderSecondary}
      >
        <Space>
          <Avatar
            size={28}
            icon={<UserOutlined />}
            style={{ color: token.colorPrimary, background: token.colorPrimaryBg }}
          />

          <Typography.Text hidden={collapsed}>黑山老妖</Typography.Text>
        </Space>

        {!collapsed && (
          <Space size={0}>
            <MemoryButton onDelete={chat.clearMemory} />
            <Button type="text" icon={<BellOutlined />} />
          </Space>
        )}
      </SiderFooterStyled>
    </SiderStyled>
  );
};

export default ChatSider;
