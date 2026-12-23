import { Button, Flex } from 'antd';
import { DownOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Sender } from '@ant-design/x';

interface ChatSenderProps {
  // 当前输入内容。
  value: string;

  // 当前会话是否正在生成回复。
  loading: boolean;

  // 输入内容变化。
  onChange: (value: string) => void;

  // 提交用户消息。
  onSubmit: (prompt: string) => void;

  // 停止当前会话的回复。
  onCancel: () => void;
}

/**
 * 聊天输入框，提供文本输入、底部工具栏及消息发送能力。
 * @param props 输入内容及操作回调。
 * @returns 聊天输入框。
 */
export default function ChatSender({ value, loading, onChange, onSubmit, onCancel }: ChatSenderProps) {
  return (
    <Sender
      value={value}
      loading={loading}
      onChange={onChange}
      onSubmit={onSubmit}
      onCancel={onCancel}
      placeholder="今天想帮你做些什么？"
      submitType="enter"
      autoSize={{ minRows: 3 }}
      actions={false}
      style={{
        flexShrink: 0,
        borderRadius: 24,
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.05)',
      }}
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

          {/* 模式选择及发送 */}
          <Flex align="center" gap={8}>
            <Button type="text" icon={<ThunderboltOutlined />} disabled>
              快速
              <DownOutlined style={{ fontSize: 10 }} />
            </Button>

            {loading ? (
              <LoadingButton aria-label="停止回复" title="停止回复" />
            ) : (
              <SendButton aria-label="发送" disabled={!value.trim()} />
            )}
          </Flex>
        </Flex>
      )}
    />
  );
}
