import { isDeepStrictEqual } from 'node:util';
import type { ExecutionStatus, PlanStep, ReplyUpdate, ToolProgress, TurnExecution } from '@yt-agent/queue';

/** 按首次调用排序。并行步骤独立计时，整轮耗时只算一次。 */
export function trackExecution(publish?: (update: ReplyUpdate) => void) {
  const start = Date.now();
  const calls = new Map<string, ToolProgress>();
  let closed = false;
  let plan: PlanStep[] | undefined;
  let compaction: ExecutionStatus | undefined;

  function updateCompaction(next: ExecutionStatus) {
    if (closed || compaction === next) return;
    compaction = next;
    publish?.({ compaction });
  }

  function updatePlan(next: PlanStep[]) {
    if (closed || isDeepStrictEqual(plan, next)) return;
    plan = next;
    publish?.({ plan });
  }

  function update({ tool_call_id, label, status }: ToolProgress) {
    if (closed) return;
    const now = Date.now();
    const step: ToolProgress = { tool_call_id, label, status };
    const started = calls.get(tool_call_id)?.started_at ?? (status === 'running' ? now : undefined);
    if (started !== undefined) {
      step.started_at = started;
      if (status !== 'running') step.duration_ms = Math.max(0, now - started);
    }
    calls.set(tool_call_id, step);
    publish?.(step);
  }

  function finish(status: TurnExecution['status'], memory_event?: TurnExecution['memory_event']): TurnExecution | null {
    closed = true;
    if (!calls.size && !plan && !compaction && !memory_event) return null;
    const now = Date.now();
    const interrupted = status === 'cancelled' ? 'cancelled' : 'failed';
    const tools = Array.from(calls.values(), (step): ToolProgress => {
      if (step.status !== 'running') return step;
      return {
        ...step,
        status: interrupted,
        duration_ms: Math.max(0, now - (step.started_at ?? now)),
      };
    });
    return {
      status,
      duration_ms: Math.max(0, now - start),
      tools,
      ...(plan && { plan }),
      ...(compaction && { compaction: compaction === 'running' ? interrupted : compaction }),
      ...(memory_event && { memory_event }),
    };
  }

  return { update, updatePlan, updateCompaction, finish };
}
