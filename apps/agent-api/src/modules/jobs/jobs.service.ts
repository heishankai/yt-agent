import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { chatModels } from '@yt-agent/config';
import { ErrorCode, type Job, type JobState, type Queue } from 'bullmq';

import {
  AGENT_RUN_QUEUE,
  CANCEL_REQUESTED,
  DB_RETRY,
  LEGACY_PROMPT_PROVIDER,
  PING_JOB_NAME,
  PROMPT_JOB_NAME,
  jobSessionId,
  replyPreviewKey,
  type PromptJobData,
} from '@yt-agent/queue';

import { ReplySubscriber } from './reply-subscriber';
import { replyEvents } from './reply-events';

/** 在保存提问前校验选择，客户端不能指定服务地址、凭据或任意模型。 */
export function selectProvider(provider: unknown) {
  const models = chatModels();
  const model =
    provider === undefined ? models.find((item) => item.available) : models.find((item) => item.provider === provider);
  if (!model) throw new BadRequestException(provider === undefined ? '暂无可用模型' : '不支持的模型');
  if (!model.available) throw new BadRequestException(`${model.name} 模型尚未配置`);
  return model.provider;
}

// 正在结束的任务以 Worker 实际提交的结果为准。排队时取消则无需等 Worker 空闲。
function runState(state: JobState, job: Job) {
  if (state === 'completed') return job.returnvalue?.cancelled ? 'cancelled' : state;
  if (state === 'active' || state === 'failed') return state;
  return job.progress === CANCEL_REQUESTED ? 'cancelled' : state;
}

/**
 * 将失败原因转换成可展示的文案，避免暴露模型或服务端的内部信息。
 * @param reason BullMQ 记录的失败原因。
 * @returns 面向用户的失败说明。
 */
function describeFailure(reason?: string): string {
  if (reason === '读取附件失败，请稍后重试') return reason;
  if (reason === '当前模型不支持图片') return '当前模型不支持图片，请切换模型后重试。';
  if (reason === '模型返回了空文本' || reason === '模型未返回助手消息') {
    return '模型未返回回复内容，请稍后再试。';
  }
  if (
    reason === '缺少 BASE_URL、API_KEY 或 MODAL' ||
    /^请设置环境变量 (?:OPENAI_)?(?:BASE_URL|API_KEY|MODAL)$/.test(reason ?? '') ||
    /^(?:OPENAI_)?BASE_URL 必须是/.test(reason ?? '') ||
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
    // 提问 ID 同时作为任务 ID，刷新时可直接定位，避免遍历整条队列。
    const options = data.user_message_id ? { jobId: data.user_message_id, ...DB_RETRY } : {};
    const job = await this.queue.add(PROMPT_JOB_NAME, data, options);
    this.logger.log(JSON.stringify({ event: 'prompt.queued', job_id: job.id, session_id: jobSessionId(data) }));
    return { job_id: job.id };
  }

  /** 仅从已校验归属的提问恢复任务，忽略已清理或未成功入队的记录。 */
  async findRun(session_id: string, user_message_id: string) {
    const job = await this.queue.getJob(user_message_id);
    if (!job || job.name !== PROMPT_JOB_NAME || jobSessionId(job.data) !== session_id) return;
    const state = await job.getState();
    if (state === 'unknown' || state === 'failed') return;
    if (state === 'completed') return { completed: true };
    if (runState(state, job) === 'cancelled') return;
    return {
      job_id: job.id,
      provider: job.data.provider ?? LEGACY_PROMPT_PROVIDER,
      stopping: job.progress === CANCEL_REQUESTED,
    };
  }

  /**
   * 检查尚未结束的会话任务，包含因并发限制而推迟的提问。
   * @param session_id 已校验归属的会话 ID。
   * @returns 目标会话是否有待执行或正在执行的任务。
   */
  async hasPendingRun(session_id: string): Promise<boolean> {
    const jobs = await this.queue.getJobs(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children']);
    return jobs.some(
      (job) =>
        job.name === PROMPT_JOB_NAME && jobSessionId(job.data) === session_id && job.progress !== CANCEL_REQUESTED,
    );
  }

  async cancelRun(job_id: string, session_id: string) {
    const job = await this.getSessionPrompt(job_id, session_id);
    const state = await job.getState();
    if (state === 'unknown') throw new NotFoundException('任务不存在');
    if (state !== 'completed' && state !== 'failed' && job.progress !== CANCEL_REQUESTED) {
      await job.updateProgress(CANCEL_REQUESTED);
    }
    return { job_id, state: runState(state, job) };
  }

  /**
   * 从队列取出本轮的回复 ID，客户端无权指定 Redis 频道。
   * @param job_id 当前页面提交的队列任务。
   * @param session_id 已通过身份校验的会话。
   * @returns 当前任务的实时预览和状态变化。
   * @throws 任务已清理、跨会话或缺少回复 ID 时返回 404。
   */
  async openRunStream(job_id: string, session_id: string) {
    const {
      data: { reply_message_id },
    } = await this.getSessionPrompt(job_id, session_id);
    if (!reply_message_id) throw new NotFoundException('任务不存在');
    const readState = async () => {
      const state = await this.queue.getJobState(job_id);
      if (state === 'active' || state === 'unknown' || state === 'failed') return state;
      const job = await this.queue.getJob(job_id);
      return job ? runState(state, job) : 'unknown';
    };
    return replyEvents(this.subscriber, reply_message_id, readState, async () => {
      const job = await this.queue.getJob(job_id);
      if (!job?.attemptsStarted || job.finishedOn) return [];
      const redis = await this.queue.client;
      return redis.lrange(replyPreviewKey(reply_message_id, job.attemptsStarted), 0, -1);
    });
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
      await job.retry('failed', { resetAttemptsMade: true });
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
    const status = await this.queue.getJobState(job_id);

    if (status === 'unknown') {
      throw new NotFoundException('任务不存在');
    }

    const job = await this.queue.getJob(job_id);

    if (!job || jobSessionId(job.data) !== session_id) {
      throw new NotFoundException('任务不存在');
    }

    const state = runState(status, job);
    return {
      job_id,
      state,
      result: state === 'completed' ? job.returnvalue : null,
      ...(state === 'failed' ? { failure_message: describeFailure(job.failedReason) } : {}),
    };
  }
}
