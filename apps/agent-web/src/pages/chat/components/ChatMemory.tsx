import { BookOutlined, DeleteOutlined } from '@ant-design/icons';
import type { TurnExecution } from '@yt-agent/types';
import { useRequest } from 'ahooks';
import { Alert, Popover, Button, Empty, Flex, Modal, Popconfirm, Tooltip, Typography, message } from 'antd';
import { useState } from 'react';
import { deleteMemory, getMemories } from '@/services/sessions';

export function MemoryButton({ onDelete }: { onDelete: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const { data, loading, error, mutate } = useRequest(getMemories, { ready: open });
  const remove = useRequest(deleteMemory, {
    manual: true,
    onSuccess: (_, [id]) => {
      mutate((items) => items?.filter((item) => item.id !== id));
      onDelete(id);
    },
  });
  return (
    <>
      <Tooltip title="个人记忆">
        <Button type="text" aria-label="个人记忆" icon={<BookOutlined />} onClick={() => setOpen(true)} />
      </Tooltip>
      <Modal title="个人记忆" open={open} onCancel={() => setOpen(false)} footer={null} loading={loading}>
        <Typography.Paragraph type="secondary">
          YT Agent 会从对话中自动保存你的长期偏好，供后续聊天的模型参考。删除聊天会保留记忆，你可以在这里删除。
        </Typography.Paragraph>
        {error ? (
          <Alert type="error" title="个人记忆加载失败" />
        ) : data?.length ? (
          data.map(({ id, content }) => (
            <Flex key={id} gap="small" align="center" justify="space-between">
              <Typography.Text>{content}</Typography.Text>
              <Popconfirm
                title="删除这条记忆？"
                description="原聊天记录仍会保留。"
                onConfirm={() => remove.runAsync(id)}
              >
                <Button type="text" aria-label="删除记忆" disabled={remove.loading} icon={<DeleteOutlined />} />
              </Popconfirm>
            </Flex>
          ))
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无个人记忆" />
        )}
      </Modal>
    </>
  );
}

/** 按需查看当前值。历史消息中只保存版本 ID。 */
export function MemoryNotice({
  event,
  onAction,
}: {
  event: NonNullable<TurnExecution['memory_event']>;
  onAction: () => Promise<void>;
}) {
  const forget = event.action === 'forget';
  const review = useRequest(getMemories, { manual: true });
  const current = review.data?.find((item) => item.id === event.id);
  const action = useRequest(onAction, {
    manual: true,
    onSuccess: () => message.success(forget ? '已删除记忆' : '已撤销记忆更新'),
  });
  return (
    <Flex align="center" gap={4}>
      <Typography.Text type="secondary">
        <BookOutlined /> {forget ? '待删除的记忆' : '已更新记忆'}
      </Typography.Text>
      <Popover
        trigger="click"
        onOpenChange={(open) => {
          if (open) review.run();
        }}
        styles={{ container: { maxWidth: 320 } }}
        content={review.loading ? '加载中…' : review.error ? '加载失败' : (current?.content ?? '这条记忆已变更')}
      >
        <Button type="link" size="small">
          查看
        </Button>
      </Popover>
      {forget ? (
        current && (
          <Popconfirm title="删除这条记忆？" description={current.content} onConfirm={() => action.runAsync()}>
            <Button size="small" danger type="text">
              删除
            </Button>
          </Popconfirm>
        )
      ) : (
        <Button
          size="small"
          type="text"
          disabled={review.data && !current}
          loading={action.loading}
          onClick={() => action.run()}
        >
          撤销
        </Button>
      )}
    </Flex>
  );
}
