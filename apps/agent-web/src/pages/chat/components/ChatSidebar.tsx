import { useState } from 'react';
import { useRequest } from 'ahooks';
import { Avatar, Button, Flex, Grid, Menu, Popconfirm, Spin, message, Typography, theme, type MenuProps } from 'antd';
import { Conversations, type ConversationsProps } from '@ant-design/x';
import {
  AppstoreOutlined,
  DeleteOutlined,
  PlusCircleOutlined,
  ReadOutlined,
  RobotOutlined,
  SettingOutlined,
  UserOutlined,
} from '@ant-design/icons';

// services
import { deleteSession } from '@/services/sessions';
import type { useChat } from '@/hooks';

/**
 * 聊天侧边栏属性。
 */
interface ChatSidebarProps {
  // 侧边栏是否收起。
  collapsed: boolean;

  // 当前会话 ID。
  session_id: string;

  // 与顶栏共用同一份会话列表。
  recent: ReturnType<typeof useChat>['recent'];

  // 切换当前会话。
  onSelect: (session_id: string) => void;

  // 包含后台仍在接收回复的会话。
  isRunning: (session_id: string) => boolean;

  // 删除成功后清理页面状态。
  onDeleted: (session_id: string) => void;
}

// 功能导航。
const menuItems: MenuProps['items'] = [
  {
    key: 'new',
    label: '新建聊天',
    icon: <PlusCircleOutlined />,
  },
  {
    key: 'agents',
    label: '智能体',
    icon: <RobotOutlined />,
    disabled: true,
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

/**
 * 聊天侧边栏，展示功能导航、历史会话和用户信息。
 * @param props 当前会话、折叠状态及操作回调。
 * @returns 聊天侧边栏。
 */
export default function ChatSidebar({
  collapsed,
  session_id,
  recent,
  onSelect,
  isRunning,
  onDeleted,
}: ChatSidebarProps) {
  const { token } = theme.useToken();
  const { md } = Grid.useBreakpoint();
  const [deleteId, setDeleteId] = useState<string>();

  const { data: chats = [], loading, error, refresh } = recent;

  const deletion = useRequest(deleteSession, {
    manual: true,
    onSuccess(_, [id]) {
      onDeleted(id);
    },
    onFinally: () => setDeleteId(undefined),
  });

  /**
   * 等待删除请求结束，让气泡确认按钮在此期间保持加载状态。
   * @param id 用户确认删除的会话 ID。
   */
  async function confirmDelete(id: string) {
    if (deletion.loading || isRunning(id)) return;
    try {
      await deletion.runAsync(id);
    } catch (error) {
      message.error(error instanceof Error && error.name !== 'AxiosError' ? error.message : '删除失败，请稍后再试');
    }
  }

  // 将接口数据转换为 Conversations 组件需要的数据结构。
  const conversations = chats.map(({ session_id, title }) => ({
    key: session_id,
    label: title || '新会话',
  }));

  /**
   * 菜单选中后会关闭，确认气泡挂在该行的更多按钮上。
   * @param item 当前会话。
   * @returns 会话操作菜单。
   */
  const conversationMenu: ConversationsProps['menu'] = ({ key, label }) => ({
    trigger: (_, { originNode }) => {
      if (deleteId !== key) return originNode;

      return (
        <Popconfirm
          open
          placement={md ? 'right' : 'top'}
          styles={{ root: { maxWidth: 'min(320px, 100vw - 24px)' } }}
          title={`删除聊天「${label}」？`}
          description="全部消息将被永久删除，无法恢复。"
          okText="删除"
          cancelText="取消"
          okButtonProps={{ danger: true, disabled: isRunning(key) }}
          cancelButtonProps={{ disabled: deletion.loading }}
          onConfirm={() => confirmDelete(key)}
          onOpenChange={(open) => {
            if (!open && !deletion.loading) setDeleteId(undefined);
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
        disabled: deletion.loading || isRunning(key),
        onClick: () => setDeleteId(key),
      },
    ],
  });

  return (
    <Flex vertical gap={12} style={{ height: '100%' }}>
      {/* 品牌标识 */}
      <Flex
        align="center"
        justify={collapsed ? 'center' : 'flex-start'}
        gap={8}
        style={{
          height: 56,
          paddingInline: 20,
          flexShrink: 0,
        }}
      >
        <RobotOutlined style={{ fontSize: 22 }} />

        {!collapsed && (
          <Typography.Title level={5} style={{ margin: 0 }}>
            YT Agent
          </Typography.Title>
        )}
      </Flex>

      {/* 功能导航 */}
      <Menu
        mode="inline"
        items={menuItems}
        selectedKeys={session_id ? [] : ['new']}
        onClick={({ key }) => {
          if (key === 'new') {
            onSelect('');
          }
        }}
        style={{
          width: '100%',
          background: 'transparent',
          borderInlineEnd: 0,
        }}
      />

      {/* 历史会话 */}
      <Flex vertical style={{ flex: 1, minHeight: 0 }}>
        {!collapsed && (
          <>
            {loading && <Spin size="small" />}

            {error && (
              <Button type="text" onClick={refresh}>
                会话加载失败，点击重试
              </Button>
            )}

            {!loading && !error && !conversations.length && (
              <Typography.Text type="secondary" style={{ paddingInline: 20 }}>
                暂无聊天记录
              </Typography.Text>
            )}

            <Conversations
              aria-label="最近聊天"
              items={conversations}
              activeKey={session_id}
              onActiveChange={onSelect}
              menu={conversationMenu}
              style={{
                flex: 1,
                minHeight: 0,
                padding: '0 12px',
                overflowY: 'auto',
                overscrollBehaviorY: 'none',
              }}
            />
          </>
        )}
      </Flex>

      {/* 底部用户信息 */}
      <Flex
        align="center"
        justify={collapsed ? 'center' : 'space-between'}
        style={{
          marginTop: 'auto',
          flexShrink: 0,
          padding: '12px 16px',
          borderTop: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Flex align="center" gap={10}>
          <Avatar size={28} icon={<UserOutlined />} />

          {!collapsed && <Typography.Text>用户名称</Typography.Text>}
        </Flex>

        {!collapsed && <Button type="text" aria-label="设置" icon={<SettingOutlined />} disabled />}
      </Flex>
    </Flex>
  );
}
