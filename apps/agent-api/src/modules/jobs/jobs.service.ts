import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ErrorCode, type Queue } from 'bullmq';

import { AGENT_RUN_QUEUE, PING_JOB_NAME, PROMPT_JOB_NAME, jobSessionId, type PromptJobData } from '@yt-agent/queue';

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
  ) {}

  /**
   * 提交一个 ping 任务到队列中，返回任务 ID
   * @returns
   */
  async submitPing() {
    const job = await this.queue.add(PING_JOB_NAME, {});
    return { job_id: job.id };
  }

  /**
   * 将用户输入放入队列，返回可用于查询模型回复的任务 ID
   * @param data
   * @returns
   */
  async submitPrompt(data: PromptJobData) {
    const job = await this.queue.add(PROMPT_JOB_NAME, data);
    this.logger.log(JSON.stringify({ event: 'prompt.queued', job_id: job.id, session_id: jobSessionId(data) }));
    return { job_id: job.id };
  }

  async retryRun(job_id: string, session_id: string) {
    const job = await this.queue.getJob(job_id);
    if (!job || job.name !== PROMPT_JOB_NAME || jobSessionId(job.data) !== session_id) {
      throw new NotFoundException('任务不存在');
    }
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
