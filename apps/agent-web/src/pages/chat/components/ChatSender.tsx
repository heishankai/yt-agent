import { Button, Dropdown, Flex } from 'antd';
import { DownOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Sender } from '@ant-design/x';
import { SenderFrame } from '../styled';

// type
import type { useChat } from '@/hooks';

interface ChatSenderProps {
  chat: ReturnType<typeof useChat>;
}

const senderColors = [
  { color: '#ad8aff', percent: 27 },
  { color: '#678aff', percent: 70 },
  { color: '#36e4ce', percent: 100 },
];

/**
 * 聊天输入框，提供文本输入、底部工具栏及消息发送能力。
 * @param props 输入内容及操作回调。
 * @returns 聊天输入框。
 */
export default function ChatSender({ chat }: ChatSenderProps) {
  const { model, models } = chat;
  const items = models.map(({ provider, name, model_id, available }) => ({
    key: provider,
    label: name,
    extra: available ? model_id : '未配置',
    disabled: !available,
    onClick: () => chat.selectModel(provider),
  }));

  return (
    <SenderFrame count={2} size={240} color={senderColors}>
      <Sender
        value={chat?.prompt}
        loading={chat?.loading}
        onChange={chat?.setPrompt}
        onSubmit={chat?.handleSubmit}
        onCancel={chat?.handleCancel}
        placeholder="今天想帮你做些什么？"
        submitType="enter"
        autoSize={{ minRows: 3 }}
        actions={false}
        styles={{
          input: {
            fontSize: 16,
            lineHeight: 1.6,
            // 最多十行，小窗口内给消息列表和发送按钮留出空间。
            maxHeight: 'min(10lh, 35dvh)',
            overscrollBehaviorY: 'none',
          },
          content: {
            padding: '16px 16px 8px',
          },
          footer: {
            padding: '4px 12px 12px',
          },
        }}
        footer={({ components: { SendButton, LoadingButton } }) => (
          <Flex align="center" justify="space-between">
            {/* 附件入口 */}
            <Button type="text" aria-label="添加附件" icon={<PlusOutlined />} disabled />

            {/* 模型选择及发送 */}
            <Flex align="center" gap={8}>
              <Dropdown
                trigger={['click']}
                placement="topRight"
                disabled={chat.loading || chat.loadingMessages || !models.length}
                menu={{ items, selectedKeys: model ? [model.provider] : [] }}
              >
                <Button type="text" icon={<ThunderboltOutlined />} title={model?.model_id}>
                  {model?.name ?? '选择模型'}
                  <DownOutlined style={{ fontSize: 10 }} />
                </Button>
              </Dropdown>

              {chat.stopping ? (
                <Button type="text" loading>
                  正在停止
                </Button>
              ) : chat.loading ? (
                <LoadingButton aria-label="停止回复" title="停止回复" />
              ) : (
                <SendButton aria-label="发送" disabled={!chat.prompt.trim() || !model?.available} />
              )}
            </Flex>
          </Flex>
        )}
      />
    </SenderFrame>
  );
}
