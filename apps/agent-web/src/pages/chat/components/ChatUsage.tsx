import { memo } from 'react';
import { Button, Divider, Flex, Popover, Progress, theme, Typography } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import type { TurnUsage } from '@yt-agent/types';

const { Text } = Typography;
const number = new Intl.NumberFormat('zh-CN');
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

/** 占用是最后一次请求后的上下文快照，用量是整轮所有请求的累计值。 */
export default memo(function ChatUsage({ usage }: { usage?: TurnUsage | null }) {
  const { token } = theme.useToken();
  if (!usage) return null;

  const { context_tokens: used, context_window: limit, auto_compaction } = usage;
  const context = used != null && limit != null && limit > 0 ? { used, limit, ratio: used / limit } : null;
  const ratio = context?.ratio;
  const breakdown = [
    ['输入（未缓存）', usage.input_tokens],
    ['输出', usage.output_tokens],
    ['缓存读取', usage.cache_read_tokens],
    ['缓存写入', usage.cache_write_tokens],
  ] as const;
  const value = ratio == null ? '暂未统计' : percent.format(ratio);
  const color = ratio != null && ratio >= 0.9 ? token.colorWarning : token.colorPrimary;
  const label = ratio == null ? '上下文窗口暂未统计' : '上下文窗口已用 ' + value;
  const details = () => (
    <Flex
      vertical
      gap={6}
      style={{
        width: 'min(264px, 100vw - 64px)',
        maxHeight: 'calc(100dvh - 64px)',
        overflowY: 'auto',
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      <Flex justify="space-between">
        <Text strong>上下文窗口</Text>
        <Text strong style={{ color: ratio == null ? token.colorTextSecondary : color }}>
          {value}
        </Text>
      </Flex>
      {context && (
        <>
          <Progress percent={context.ratio * 100} showInfo={false} strokeColor={color} size="small" />
          <Text type="secondary">
            {number.format(context.used)} / {number.format(context.limit)} Token
          </Text>
        </>
      )}
      {auto_compaction != null && <Text type="secondary">自动压缩已{auto_compaction ? '开启' : '关闭'}</Text>}
      <Divider style={{ marginBlock: 6 }} />
      <Flex justify="space-between">
        <Text strong>最近一轮用量</Text>
        <Text strong>{number.format(usage.total_tokens)} Token</Text>
      </Flex>
      <Text type="secondary" ellipsis={{ tooltip: usage.model_id }}>
        {usage.model_id}
      </Text>
      {breakdown.map(([name, count]) => (
        <Flex key={name} justify="space-between">
          <Text type="secondary">{name}</Text>
          <Text>{number.format(count)}</Text>
        </Flex>
      ))}
    </Flex>
  );

  return (
    <Popover placement="topLeft" trigger="click" content={details}>
      <Button
        type="text"
        aria-label={label}
        title={label}
        icon={
          ratio == null ? (
            <InfoCircleOutlined />
          ) : (
            <Progress
              type="circle"
              size={17}
              strokeWidth={15}
              strokeColor={color}
              railColor={token.colorTextQuaternary}
              percent={ratio * 100}
              showInfo={false}
            />
          )
        }
      />
    </Popover>
  );
});
