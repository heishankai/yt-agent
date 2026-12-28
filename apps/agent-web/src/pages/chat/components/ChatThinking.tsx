import { useState } from 'react';
import { useInterval } from 'ahooks';
import { HistoryOutlined, ExclamationCircleOutlined, GlobalOutlined, LoadingOutlined } from '@ant-design/icons';
import { Think, ThoughtChain } from '@ant-design/x';
import { theme, Typography } from 'antd';
import type { ToolProgress, TurnExecution } from '@yt-agent/types';
import { ThinkingStatus, ExecutionToggle } from '../styled';

const toolStatus = {
  running: (label: string) => ({ status: 'loading', title: `正在${label}…`, blink: true }) as const,
  completed: (label: string) => ({ status: 'success', title: `已${label}` }) as const,
  cancelled: (label: string) => ({ status: 'abort', title: `${label}已停止` }) as const,
  failed: (label: string) => ({ status: 'error', title: `${label}失败` }) as const,
};

/**
 * 将本轮多次联网检索合并为一行，按实际调用状态区分进行中、完成和失败。
 * @param props 已按调用 ID 去重的搜索进度。
 * @returns 搜索状态提示。
 */
const SearchProgress = ({ searches }: { searches: ToolProgress[] }) => {
  const { token } = theme.useToken();
  const running = searches.some(({ status }) => status === 'running');
  const failed = searches.filter(({ status }) => status === 'failed').length;
  const total = searches.length;
  const allFailed = failed === total;
  let title = total === 1 ? '已联网搜索' : `已联网搜索 ${total} 次`;
  if (running) title = '正在联网搜索…';
  else if (allFailed) title = '联网搜索失败';
  else if (failed) title += `，其中 ${failed} 次失败`;

  return (
    <ThoughtChain.Item
      variant="text"
      style={{ color: allFailed ? token.colorErrorText : token.colorTextSecondary, gap: token.marginXS }}
      icon={running ? <LoadingOutlined /> : allFailed ? <ExclamationCircleOutlined /> : <GlobalOutlined />}
      title={title}
    />
  );
};

function duration(ms: number) {
  if (ms < 1000) return `${ms} 毫秒`;
  if (ms < 60_000) return `${+(ms / 1000).toFixed(1)} 秒`;
  return `${Math.floor(ms / 60_000)} 分 ${Math.floor(ms / 1000) % 60} 秒`;
}

function Steps({ tools, live }: { tools: ToolProgress[]; live: boolean }) {
  const [now, setNow] = useState(Date.now);
  const running = tools.some((step) => step.status === 'running' && step.started_at !== undefined);
  useInterval(() => setNow(Date.now()), live && running ? 1000 : undefined);
  // 实时搜索合并为一行，历史记录按调用顺序逐次展示。
  const searches = live ? tools.filter(({ label }) => label === '联网搜索') : [];
  return (
    <ThinkingStatus role="status" vertical gap={4}>
      {tools.map((step) => {
        if (live && step.label === '联网搜索')
          return step === searches[0] ? <SearchProgress key="search" searches={searches} /> : null;
        const elapsed =
          step.duration_ms ??
          (step.started_at !== undefined && now > step.started_at ? now - step.started_at : undefined);
        return (
          <ThoughtChain.Item
            key={step.tool_call_id}
            variant="text"
            {...toolStatus[step.status](step.label)}
            description={
              elapsed !== undefined && <Typography.Text type="secondary">{duration(elapsed)}</Typography.Text>
            }
          />
        );
      })}
    </ThinkingStatus>
  );
}

const summaries = { completed: '执行完成', cancelled: '已停止', failed: '执行失败' };

function ChatThinking({ tools = [], execution }: { tools?: ToolProgress[]; execution?: TurnExecution | null }) {
  const [expanded, setExpanded] = useState(!execution);
  if (!tools.length) {
    return (
      <ThinkingStatus role="status">
        <ThoughtChain.Item variant="text" title="正在思考…" blink />
      </ThinkingStatus>
    );
  }

  const progress = <Steps tools={tools} live={!execution} />;
  if (!execution && tools.every(({ label }) => label === '联网搜索')) return progress;
  const failed = tools.filter(({ status }) => status === 'failed').length;
  const title = execution
    ? `${summaries[execution.status]} · ${tools.length} 步 · 用时 ${duration(execution.duration_ms)}`
    : `工具调用（${tools.length}）`;
  return (
    <Think
      expanded={expanded}
      onExpand={setExpanded}
      loading={!execution && tools.some(({ status }) => status === 'running')}
      icon={failed || execution?.status === 'failed' ? <ExclamationCircleOutlined /> : <HistoryOutlined />}
      title={
        <ExecutionToggle type="text" size="small" aria-expanded={expanded}>
          {title}
          {failed > 0 && <Typography.Text type="danger">{failed} 步失败</Typography.Text>}
        </ExecutionToggle>
      }
    >
      {progress}
    </Think>
  );
}

export default ChatThinking;
