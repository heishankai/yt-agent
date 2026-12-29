import { memo, useEffect, useRef, useState } from 'react';
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  LoadingOutlined,
  ProfileOutlined,
  PauseCircleOutlined,
} from '@ant-design/icons';
import { Think, ThoughtChain } from '@ant-design/x';
import { theme, Typography } from 'antd';
import type { PlanStep } from '@yt-agent/types';
import { ExecutionToggle, PlanPanel, ThinkingStatus } from '../styled';

export function planCount(plan: PlanStep[]) {
  return `${plan.filter(({ status }) => status === 'completed').length}/${plan.length}`;
}

export function PlanSteps({ plan, live = false }: { plan: PlanStep[]; live?: boolean }) {
  const { token } = theme.useToken();
  const list = useRef<HTMLDivElement>(null);
  const icons = {
    completed: <CheckCircleFilled aria-label="已完成" style={{ color: token.colorSuccess }} />,
    pending: <ClockCircleOutlined aria-label="待执行" />,
    in_progress: live ? (
      <LoadingOutlined aria-label="进行中" style={{ color: token.colorPrimary }} />
    ) : (
      <PauseCircleOutlined aria-label="未完成" />
    ),
  };

  // 只滚动计划列表，避免把正在阅读的聊天记录拉回底部。
  useEffect(() => {
    const box = list.current;
    const current = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!box || !current) return;
    const top = current.offsetTop;
    const bottom = top + current.offsetHeight;
    if (top < box.scrollTop || current.offsetHeight >= box.clientHeight) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [plan]);

  return (
    <ThinkingStatus ref={list} role="list" aria-label="计划步骤" vertical gap={6}>
      {plan.map(({ step, status }, index) => (
        <ThoughtChain.Item
          key={String(index)}
          role="listitem"
          aria-current={live && status === 'in_progress' ? 'step' : undefined}
          variant="text"
          styles={{ title: { whiteSpace: 'normal', overflowWrap: 'anywhere', verticalAlign: 'top' } }}
          icon={icons[status]}
          title={step}
          style={{ color: live && status === 'in_progress' ? token.colorText : token.colorTextSecondary }}
        />
      ))}
    </ThinkingStatus>
  );
}

export default memo(function ChatPlan({ plan }: { plan: PlanStep[] }) {
  const [expanded, setExpanded] = useState(true);
  const current = plan.find(({ status }) => status === 'in_progress');
  return (
    <PlanPanel role="region" aria-label="任务计划">
      <Think
        expanded={expanded}
        onExpand={setExpanded}
        icon={<ProfileOutlined />}
        title={
          <ExecutionToggle type="text" size="small" aria-expanded={expanded}>
            任务计划
            <Typography.Text type="secondary" aria-live="polite">
              {planCount(plan)}
            </Typography.Text>
            {!expanded && current && <Typography.Text ellipsis>{current.step}</Typography.Text>}
          </ExecutionToggle>
        }
      >
        <PlanSteps plan={plan} live />
      </Think>
    </PlanPanel>
  );
});
