import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { redisConfig } from '@yt-agent/config';
import { PLAN_LIMIT } from '@yt-agent/constants';
import type { PlanStep, ReplyDelta, ToolProgress } from '@yt-agent/queue';
import { Redis } from 'ioredis';

type Listener = (packet: ReplyDelta) => void;

interface Subscription {
  // 共享首次订阅的确认结果，避免同一频道重复发起 SUBSCRIBE。
  ready: Promise<unknown>;
  // 每个打开的页面各有一个监听。
  listeners: Set<Listener>;
}

/** 只放行展示所需的字段，损坏的工具状态不影响同批正文。 */
function parseTool(tool: ToolProgress): ToolProgress | undefined {
  if (typeof tool?.tool_call_id !== 'string' || typeof tool.label !== 'string') return;
  const { tool_call_id, label, status } = tool;
  if (!['running', 'completed', 'failed', 'cancelled'].includes(status)) return;
  const result: ToolProgress = { tool_call_id, label, status };
  for (const key of ['started_at', 'duration_ms'] as const) {
    const value = tool[key];
    if (value !== undefined && Number.isSafeInteger(value) && value >= 0) result[key] = value;
  }
  return result;
}

// 整份计划一起校验，避免损坏的片段覆盖上一次有效进度。
function parsePlan(steps: PlanStep[]): PlanStep[] | undefined {
  if (!Array.isArray(steps) || !steps.length || steps.length > PLAN_LIMIT.steps) return;
  const plan: PlanStep[] = [];
  let active = 0;
  for (const item of steps) {
    if (typeof item?.step !== 'string' || !item.step.trim() || Array.from(item.step).length > PLAN_LIMIT.chars) return;
    const { step, status } = item;
    if (!['pending', 'in_progress', 'completed'].includes(status)) return;
    if (status === 'in_progress' && ++active > 1) return;
    plan.push({ step, status });
  }
  return plan;
}

/**
 * 校验频道数据，忽略损坏的正文和无效的序号。
 * @param raw Redis 收到的原始消息。
 * @returns 有效的回复片段，格式不符时返回 undefined。
 */
export function parseDelta(raw: string): ReplyDelta | undefined {
  try {
    const packet: ReplyDelta = JSON.parse(raw);
    if (typeof packet?.delta !== 'string') return;
    if (!Number.isSafeInteger(packet.attempt) || packet.attempt < 1) return;
    if (!Number.isSafeInteger(packet.seq) || packet.seq < 0) return;
    const { attempt, seq, delta, tools } = packet;
    const result: ReplyDelta = { attempt, seq, delta };
    if (Array.isArray(tools)) result.tools = tools.map(parseTool).filter((tool) => tool !== undefined);
    if (packet.compaction && ['running', 'completed', 'failed', 'cancelled'].includes(packet.compaction)) {
      result.compaction = packet.compaction;
    }
    if (packet.plan) {
      const plan = parsePlan(packet.plan);
      if (plan) result.plan = plan;
    }
    return result;
  } catch {
    return;
  }
}

@Injectable()
export class ReplySubscriber implements OnModuleDestroy {
  private readonly logger = new Logger(ReplySubscriber.name);
  private readonly channels = new Map<string, Subscription>();
  private readonly redis = new Redis({
    ...redisConfig(),
    maxRetriesPerRequest: 1,
    commandTimeout: 3000,
  });

  constructor() {
    this.redis.on('error', () => this.logger.warn('订阅连接异常，最终回复仍可从聊天记录读取'));
    this.redis.on('message', (channel: string, raw: string) => {
      const group = this.channels.get(channel);
      if (!group) return;
      const packet = parseDelta(raw);
      if (!packet) return;
      for (const receive of group.listeners) receive(packet);
    });
  }

  /**
   * 让多个页面共享同一条回复的订阅。
   * @param channel 服务端校验任务归属后得到的频道。
   * @param receive 当前页面接收实时增量的回调。
   * @returns 订阅确认和仅移除本页监听的方法。
   */
  listen(channel: string, receive: Listener) {
    const group = this.channels.get(channel) ?? this.subscribe(channel);
    group.listeners.add(receive);
    return {
      ready: group.ready,
      close: () => {
        if (!group.listeners.delete(receive) || group.listeners.size > 0) return;
        this.channels.delete(channel);
        void this.redis.unsubscribe(channel).catch(() => this.logger.warn('取消实时订阅失败'));
      },
    };
  }

  /**
   * 首个页面进入时创建订阅，立即登记以便其他页面复用。
   * @param channel 回复频道。
   * @returns 共享的订阅和页面监听集合。
   */
  private subscribe(channel: string): Subscription {
    const group = { ready: this.redis.subscribe(channel), listeners: new Set<Listener>() };
    this.channels.set(channel, group);
    return group;
  }

  /**
   * 服务退出时释放所有订阅。
   */
  onModuleDestroy() {
    this.channels.clear();
    this.redis.disconnect();
  }
}
