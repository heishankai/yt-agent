import { memo, useState } from 'react';
import { useInterval } from 'ahooks';
import { HistoryOutlined, ExclamationCircleOutlined, GlobalOutlined, LoadingOutlined } from '@ant-design/icons';
import { Bubble, Think, ThoughtChain } from '@ant-design/x';
import { theme, Typography } from 'antd';
import type { ExecutionStatus, ToolProgress, TurnExecution } from '@yt-agent/types';
import { PlanSteps, planCount } from './ChatPlan';
import { ThinkingStatus, ExecutionToggle } from '../styled';

const compactionLabels = {
  running: '正在压缩上下文…',
  completed: '上下文已压缩',
  cancelled: '上下文压缩已停止',
  failed: '上下文压缩失败',
};

export const CompactionNotice = memo(function CompactionNotice({ status }: { status: ExecutionStatus }) {
  const { token } = theme.useToken();
  const running = status === 'running';
  return (
    <Bubble.Divider
      dividerProps={{ plain: true, style: { marginBlock: token.marginXS } }}
      content={
        <ThoughtChain.Item
          role="status"
          variant="text"
          title={compactionLabels[status]}
          blink={running}
          icon={running ? <LoadingOutlined /> : status === 'failed' && <ExclamationCircleOutlined />}
          style={{ color: status === 'failed' ? token.colorWarningText : token.colorTextSecondary, padding: 0 }}
        />
      }
    />
  );
});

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

function executionTitle({ status, plan, tools, duration_ms }: TurnExecution) {
  const incomplete = plan?.some((item) => item.status !== 'completed');
  const result = status === 'completed' && incomplete ? '执行结束' : summaries[status];
  const progress = plan?.length ? `计划 ${planCount(plan)}` : `${tools.length} 步`;
  return `${result} · ${progress} · 用时 ${duration(duration_ms)}`;
}

function ChatThinking({ tools = [], execution }: { tools?: ToolProgress[]; execution?: TurnExecution | null }) {
  const [expanded, setExpanded] = useState(!execution);
  const plan = execution?.plan;
  if (!tools.length && !plan?.length) {
    return (
      <ThinkingStatus role="status">
        <ThoughtChain.Item variant="text" title="正在思考…" blink />
      </ThinkingStatus>
    );
  }

  const progress = tools.length ? <Steps tools={tools} live={!execution} /> : null;
  if (!execution && tools.every(({ label }) => label === '联网搜索')) return progress;
  const failed = tools.filter(({ status }) => status === 'failed').length;
  const title = execution ? executionTitle(execution) : `工具调用（${tools.length}）`;
  return (
    <Think
      expanded={expanded}
      onExpand={setExpanded}
      loading={!execution && tools.some(({ status }) => status === 'running')}
      icon={failed || execution?.status === 'failed' ? <ExclamationCircleOutlined /> : <HistoryOutlined />}
      title={
        <ExecutionToggle type="text" size="small" aria-expanded={expanded}>
          {title}
          {failed > 0 && (
            <Typography.Text type="danger">
              {failed} {plan?.length ? '次工具调用失败' : '步失败'}
            </Typography.Text>
          )}
        </ExecutionToggle>
      }
    >
      {!!plan?.length && <PlanSteps plan={plan} />}
      {!!plan?.length && tools.length > 0 && (
        <Typography.Text type="secondary">工具调用（{tools.length}）</Typography.Text>
      )}
      {progress}
    </Think>
  );
}

export default ChatThinking;
