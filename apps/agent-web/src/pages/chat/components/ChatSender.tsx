import { useEffect, useRef, type ComponentRef } from 'react';
import { BorderBeam, Button, Dropdown, Flex, Tag, message } from 'antd';
import { DownOutlined, LinkOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Actions, Attachments, Sender } from '@ant-design/x';
import ChatUsage from './ChatUsage';
import { ChatInput } from '../styled';
import { acceptedFiles, attachmentError, supportedFiles } from '@/services/attachments';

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
  const { model, models, attachments } = chat;
  const senderRef = useRef<ComponentRef<typeof Sender>>(null);
  const attachmentsRef = useRef<ComponentRef<typeof Attachments>>(null);
  const hasAttachments = attachments.length > 0 || !!chat.reference;
  useEffect(() => {
    if (chat.reference) senderRef.current?.focus();
  }, [chat.reference?.id]);
  const attachmentsDisabled = chat.loadingMessages || chat.loading;
  const items = models.map(({ provider, name, model_id, available }) => ({
    key: provider,
    label: name,
    extra: available ? model_id : '未配置',
    disabled: !available,
    onClick: () => chat.selectModel(provider),
  }));

  return (
    <BorderBeam count={2} size={240} color={senderColors}>
      <ChatInput
        ref={senderRef}
        value={chat.prompt}
        loading={chat.loading}
        onChange={chat.setPrompt}
        onSubmit={chat.handleSubmit}
        onCancel={chat.handleCancel}
        onPasteFile={(files) => {
          if (!attachmentsDisabled) Array.from(files).forEach((file) => attachmentsRef.current?.upload(file));
        }}
        header={
          <Sender.Header
            forceRender
            open={hasAttachments}
            closable={false}
            style={{ border: 0 }}
            styles={{ content: { padding: 0 } }}
          >
            {chat.reference && (
              <Tag
                color="blue"
                closable
                onClose={() => chat.setReference()}
                style={{
                  margin: '12px 16px',
                  maxWidth: 'calc(100% - 32px)',
                  whiteSpace: 'normal',
                  overflowWrap: 'anywhere',
                }}
              >
                基于 {chat.reference.name} 修改
              </Tag>
            )}
            <Attachments
              style={{ display: attachments.length ? undefined : 'none' }}
              key={chat.session_id}
              ref={attachmentsRef}
              disabled={attachmentsDisabled}
              multiple
              overflow="scrollX"
              items={attachments}
              beforeUpload={() => false}
              styles={{ upload: { display: 'none' } }}
              onChange={({ fileList }) => {
                const error = attachmentError(fileList);
                if (error) return void message.error({ key: 'attachment', content: error });
                chat.setAttachments(fileList);
              }}
              getDropContainer={() => senderRef.current?.nativeElement}
              placeholder={{ title: '松开添加附件' }}
            />
          </Sender.Header>
        }
        placeholder="今天想帮你做些什么？"
        submitType="enter"
        autoSize={{ minRows: 3 }}
        suffix={false}
        styles={{
          input: {
            fontSize: 16,
            lineHeight: 1.6,
            // 最多十行，小窗口内给消息列表和发送按钮留出空间。
            maxHeight: 'min(10lh, 35dvh)',
            overscrollBehaviorY: 'none',
          },
          content: {
            padding: hasAttachments ? '0 16px 8px' : '16px 16px 8px',
          },
          footer: {
            padding: '4px 12px 12px',
          },
        }}
        footer={(_, { components: { SendButton, LoadingButton } }) => (
          <Flex align="center" justify="space-between">
            <Actions
              items={[
                {
                  key: 'attachments',
                  actionRender: (
                    <Button
                      type="text"
                      aria-label="添加附件"
                      title={supportedFiles}
                      icon={<LinkOutlined />}
                      disabled={attachmentsDisabled}
                      onClick={() => attachmentsRef.current?.select({ multiple: true, accept: acceptedFiles })}
                    />
                  ),
                },
                { key: 'usage', actionRender: <ChatUsage usage={chat.usage} /> },
              ]}
            />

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
    </BorderBeam>
  );
}
