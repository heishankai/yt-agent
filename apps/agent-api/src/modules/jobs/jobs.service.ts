import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ErrorCode, type Queue } from 'bullmq';

import { AGENT_RUN_QUEUE, PING_JOB_NAME, PROMPT_JOB_NAME, jobSessionId, type PromptJobData } from '@yt-agent/queue';

import { ReplySubscriber } from './reply-subscriber';
import { replyEvents } from './reply-events';

/**
 * 将失败原因转换成可展示的文案，避免暴露模型或服务端的内部信息。
 * @param reason BullMQ 记录的失败原因。
 * @returns 面向用户的失败说明。
 */
function describeFailure(reason?: string): string {
  if (reason === '模型返回了空文本' || reason === '模型未返回助手消息') {
    return '模型未返回回复内容，请稍后再试。';
  }
  if (
    reason === '缺少 BASE_URL、API_KEY 或 MODAL' ||
    /^请设置环境变量 (?:BASE_URL|API_KEY|MODAL)$/.test(reason ?? '') ||
    reason?.startsWith('BASE_URL 必须是') ||
    reason?.startsWith('Pi 未选中配置的模型：')
  ) {
    return '模型配置异常，请联系管理员检查配置。';
  }
  return '本次任务未能完成，请稍后再试。';
}

@Injectable()
export class JobsService {
  private readonly logger = new Logger(JobsService.name);

  constructor(
    @InjectQueue(AGENT_RUN_QUEUE)
    private readonly queue: Queue,
    private readonly subscriber: ReplySubscriber,
  ) {}

  /**
   * 提交用于检查 Worker 的 ping 任务。
   * @returns 入队后的任务 ID。
   */
  async submitPing() {
    const job = await this.queue.add(PING_JOB_NAME, {});
    return { job_id: job.id };
  }

  /**
   * 将本轮提问交给 Worker。
   * @param data 本轮提问和关联的会话、消息 ID。
   * @returns 用于订阅或查询回复的任务 ID。
   */
  async submitPrompt(data: PromptJobData) {
    const job = await this.queue.add(PROMPT_JOB_NAME, data);
    this.logger.log(JSON.stringify({ event: 'prompt.queued', job_id: job.id, session_id: jobSessionId(data) }));
    return { job_id: job.id };
  }

  /**
   * 检查尚未结束的会话任务，包含因并发限制而推迟的提问。
   * @param session_id 已校验归属的会话 ID。
   * @returns 目标会话是否有待执行或正在执行的任务。
   */
  async hasPendingRun(session_id: string): Promise<boolean> {
    const jobs = await this.queue.getJobs(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children']);
    return jobs.some((job) => job.name === PROMPT_JOB_NAME && jobSessionId(job.data) === session_id);
  }

  /**
   * 从队列取出本轮的回复 ID，客户端无权指定 Redis 频道。
   * @param job_id 当前页面提交的队列任务。
   * @param session_id 已通过身份校验的会话。
   * @returns 当前任务的实时预览和状态变化。
   * @throws 任务已清理、跨会话或缺少回复 ID 时返回 404。
   */
  async openRunStream(job_id: string, session_id: string) {
    const { data } = await this.getSessionPrompt(job_id, session_id);
    if (!data.reply_message_id) throw new NotFoundException('任务不存在');
    return replyEvents(this.subscriber, data.reply_message_id, () => this.queue.getJobState(job_id));
  }

  /**
   * 订阅与重试共用同一套会话归属校验，兼容升级前已提交的任务。
   * @param job_id 队列任务 ID。
   * @param session_id 当前用户已通过校验的会话 ID。
   * @returns 归属于该会话的提问任务。
   * @throws 任务不存在、类型不匹配或归属不符时返回 404。
   */
  private async getSessionPrompt(job_id: string, session_id: string) {
    const job = await this.queue.getJob(job_id);
    if (!job || job.name !== PROMPT_JOB_NAME || jobSessionId(job.data) !== session_id) {
      throw new NotFoundException('任务不存在');
    }
    return job;
  }

  /**
   * 重试原任务，保留本轮提问和回复 ID。
   * @param job_id 要重试的任务 ID。
   * @param session_id 当前会话 ID。
   * @returns 原任务 ID。
   * @throws 任务已清理或不属于当前会话时返回 404。
   */
  async retryRun(job_id: string, session_id: string) {
    const job = await this.getSessionPrompt(job_id, session_id);
    try {
      // Redis 原子地将原任务从 failed 移回等待队列，保留原提问和回复 ID。
      await job.retry('failed');
      this.logger.log(JSON.stringify({ event: 'prompt.requeued', job_id, session_id }));
    } catch (error) {
      const code = (error as { code?: ErrorCode }).code;
      if (code === ErrorCode.JobNotExist) throw new NotFoundException('任务不存在');
      // 其他请求已重试，或任务已经完成，客户端继续查询同一个任务即可。
      if (code !== ErrorCode.JobNotInState) throw error;
    }
    return { job_id };
  }

  /**
   * 查询指定会话或独立任务的状态和结果。
   * @param job_id 队列任务 ID。
   * @param session_id 已校验归属的会话 ID，独立任务查询时省略。
   * @returns 任务 ID、状态和执行结果。
   */
  async getJob(job_id: string, session_id?: string) {
    const state = await this.queue.getJobState(job_id);

    if (state === 'unknown') {
      throw new NotFoundException('任务不存在');
    }

    const job = await this.queue.getJob(job_id);

    if (!job || jobSessionId(job.data) !== session_id) {
      throw new NotFoundException('任务不存在');
    }

    return {
      job_id,
      state,
      result: state === 'completed' ? job.returnvalue : null,
      ...(state === 'failed' ? { failure_message: describeFailure(job.failedReason) } : {}),
    };
  }
}
