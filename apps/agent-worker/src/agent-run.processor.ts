import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, type Job } from 'bullmq';
import { AGENT_RUN_QUEUE, PING_JOB_NAME, PROMPT_JOB_NAME, jobSessionId, type PromptJobData } from '@yt-agent/queue';

import { ChatCapacityBusy, SessionRunService } from './session-run.service';

// 单个进程可同时等待多个模型请求；每位用户的名额由数据库跨进程统一管理。
@Processor(AGENT_RUN_QUEUE, { concurrency: 8 })
export class AgentRunProcessor extends WorkerHost {
  constructor(private readonly sessionRuns: SessionRunService) {
    super();
  }

  private readonly logger = new Logger(AgentRunProcessor.name);

  async process(job: Job<Partial<PromptJobData>>, token?: string): Promise<string> {
    switch (job.name) {
      case PING_JOB_NAME:
        this.logger.log(`收到 ping 任务，任务 ID：${job.id}`);
        return 'pong';

      case PROMPT_JOB_NAME: {
        const prompt = job.data?.prompt;
        if (typeof prompt !== 'string' || !prompt.trim()) {
          throw new Error('prompt 不能为空');
        }

        const session_id = jobSessionId(job.data);
        const { reply_message_id, user_message_id } = job.data;
        if (session_id && reply_message_id) {
          try {
            return await this.sessionRuns.run(session_id, reply_message_id, prompt, user_message_id);
          } catch (error) {
            if (!(error instanceof ChatCapacityBusy)) throw error;
            await job.moveToDelayed(Date.now() + 1000, token);
            throw new DelayedError();
          }
        }

        // 兼容独立任务和升级前没有回复 ID 的任务。
        const { runPrompt } = await import('@yt-agent/pi-adapter');
        return runPrompt(prompt);
      }

      default:
        throw new Error(`未知任务：${job.name}`);
    }
  }
}
