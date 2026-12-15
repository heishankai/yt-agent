import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AGENT_RUN_QUEUE } from '@yt-agent/queue';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';

@Module({
  imports: [
    BullModule.registerQueue({
      name: AGENT_RUN_QUEUE,
      defaultJobOptions: {
        removeOnComplete: 100, // 成功任务保留最近 100 条
        removeOnFail: 500, // 失败任务保留最近 500 条
      },
    }),
  ],
  controllers: [JobsController],
  providers: [JobsService],
  exports: [JobsService],
})
export class JobsModule {}
