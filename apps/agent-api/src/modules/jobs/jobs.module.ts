import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AGENT_RUN_QUEUE } from '@yt-agent/queue';
import { JobsController } from './jobs.controller';
import { ReplySubscriber } from './reply-subscriber';
import { JobsService } from './jobs.service';

@Module({
  imports: [
    BullModule.registerQueue({
      name: AGENT_RUN_QUEUE,
      defaultJobOptions: {
        // 多个 Worker 集中完成时，为浏览器查询结果留出时间，并限制历史任务数量。
        removeOnComplete: { age: 120, count: 5000 },
        removeOnFail: 500, // 失败任务保留最近 500 条
      },
    }),
  ],
  controllers: [JobsController],
  providers: [JobsService, ReplySubscriber],
  exports: [JobsService],
})
export class JobsModule {}
