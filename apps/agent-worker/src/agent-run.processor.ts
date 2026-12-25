import { OnQueueEvent, Processor, QueueEventsHost, QueueEventsListener, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, Job, UnrecoverableError, type JobProgress } from 'bullmq';
import { workerConfig } from '@yt-agent/config';
import {
  AGENT_RUN_QUEUE,
  CANCEL_REQUESTED,
  LEGACY_PROMPT_PROVIDER,
  PING_JOB_NAME,
  PROMPT_JOB_NAME,
  jobSessionId,
  type PromptJobData,
} from '@yt-agent/queue';

import { ChatCapacityBusy } from './chat-lease';
import { RetryableDatabaseError } from './database-retry';
import { ReplyPublisher } from './reply-stream';
import { SessionRunService } from './session-run.service';

type AgentJob = Job<Partial<PromptJobData>>;
const CAPACITY_RETRY_MS = 1000;
const cancelled = { cancelled: true };

// 单个进程可同时等待多个模型请求；每位用户的名额由数据库跨进程统一管理。
@Processor(AGENT_RUN_QUEUE, { concurrency: workerConfig().concurrency })
export class AgentRunProcessor extends WorkerHost {
  constructor(
    private readonly sessionRuns: SessionRunService,
    private readonly replies: ReplyPublisher,
  ) {
    super();
  }

  private readonly logger = new Logger(AgentRunProcessor.name);

  /**
   * 分派队列任务，名额暂满时交还 BullMQ 等待重试。
   * @param job 当前任务。
   * @param token BullMQ 用于移动任务的锁令牌。
   * @param signal BullMQ 给本次执行创建的中止信号。
   * @returns 健康检查结果、本轮最终回复或取消标记。
   * @throws 未知任务、执行失败或任务被移入延迟队列时抛出。
   */
  async process(job: AgentJob, token?: string, signal?: AbortSignal) {
    switch (job.name) {
      case PING_JOB_NAME:
        this.logger.log(`收到 ping 任务，任务 ID：${job.id}`);
        return 'pong';

      case PROMPT_JOB_NAME:
        try {
          // 任务被取出到 BullMQ 注册 signal 之间也可能收到停止请求。
          const current = signal && job.id ? await Job.fromId(this.worker, job.id) : job;
          if (current?.progress === CANCEL_REQUESTED) return cancelled;
          return await this.processPrompt(job, signal);
        } catch (error) {
          if (
            signal?.reason === CANCEL_REQUESTED &&
            (error === signal.reason || error instanceof ChatCapacityBusy || error instanceof RetryableDatabaseError)
          ) {
            return cancelled;
          }
          if (error instanceof RetryableDatabaseError) throw error;
          if (error instanceof ChatCapacityBusy) {
            await job.moveToDelayed(Date.now() + CAPACITY_RETRY_MS, token);
            throw new DelayedError();
          }
          // Pi 自己处理模型重试。禁止 BullMQ 在已生成后重放请求。
          throw new UnrecoverableError(error instanceof Error ? error.message : '任务执行失败');
        }

      default:
        throw new Error(`未知任务：${job.name}`);
    }
  }

  /**
   * 会话任务带上预览回调，旧版独立任务继续直接调用模型。
   * @param job 已确认任务名为 prompt 的任务。
   * @returns 已生成或从数据库复用的助手回复。
   * @throws 提问为空或模型调用失败时抛出。
   */
  private async processPrompt(job: AgentJob, signal?: AbortSignal) {
    const { prompt, reply_message_id, user_message_id, provider = LEGACY_PROMPT_PROVIDER } = job.data ?? {};
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt 不能为空');

    const session_id = jobSessionId(job.data);
    const trace = this.trackPrompt(job, session_id);
    if (!session_id || !reply_message_id) {
      trace.start();
      const { runPrompt } = await import('@yt-agent/pi-adapter');
      const text = await runPrompt(prompt, { provider, signal });
      trace.finish('prompt.finished');
      return text;
    }

    const stream = job.attemptsStarted > 0 ? this.replies.open(reply_message_id, job.attemptsStarted) : undefined;
    let text: string | null;
    try {
      text = await this.sessionRuns.run(
        { session_id, reply_message_id, user_message_id, prompt, provider, has_attachments: job.data.has_attachments },
        trace.start,
        stream?.write,
        signal,
      );
    } finally {
      // 最后一批预览先发完，再让 BullMQ 将任务标记为完成。
      await stream?.close();
    }
    if (text === null) return cancelled;
    trace.finish('prompt.reply_saved');
    return text;
  }

  /**
   * 分别记录排队与执行耗时。复用已有回复时未调用 start，单独记录复用事件。
   * @param job 用于读取入队时间和任务 ID。
   * @param session_id 会话 ID，旧版独立任务可以没有。
   * @returns 本轮独立的计时回调。
   */
  private trackPrompt(job: AgentJob, session_id?: string) {
    const ids = { job_id: job.id, session_id };
    let startedAt: number | undefined;
    return {
      start: () => {
        startedAt = performance.now();
        const since_enqueue_ms = Math.max(0, Date.now() - job.timestamp);
        this.logger.log(JSON.stringify({ event: 'prompt.started', ...ids, since_enqueue_ms }));
      },
      finish: (event: 'prompt.finished' | 'prompt.reply_saved') => {
        if (startedAt === undefined) {
          this.logger.log(JSON.stringify({ event: 'prompt.reply_reused', ...ids }));
          return;
        }
        const execution_ms = Math.round(performance.now() - startedAt);
        this.logger.log(JSON.stringify({ event, ...ids, execution_ms }));
      },
    };
  }
}

/** 每个进程只中止由自己持有的那一轮任务。 */
@QueueEventsListener(AGENT_RUN_QUEUE)
export class RunCancellationListener extends QueueEventsHost {
  constructor(private readonly processor: AgentRunProcessor) {
    super();
  }

  @OnQueueEvent('progress')
  onProgress({ jobId, data }: { jobId: string; data: JobProgress }) {
    if (data === CANCEL_REQUESTED) this.processor.worker.cancelJob(jobId, CANCEL_REQUESTED);
  }
}
