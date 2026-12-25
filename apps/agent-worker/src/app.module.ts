import { SandboxCapacity } from './sandbox-capacity';
import { ObjectStorage } from '@yt-agent/storage';
import { AttachmentCleanup } from './attachment-cleanup';
import { redisConfig, workerConfig } from '@yt-agent/config';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AGENT_RUN_QUEUE, ATTACHMENT_CLEANUP_QUEUE } from '@yt-agent/queue';
import { ReplyPublisher } from './reply-stream';
import { AgentRunProcessor, RunCancellationListener } from './agent-run.processor';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentMessage, postgresOptions } from '@yt-agent/database';

import { SessionRunService } from './session-run.service';

@Module({
  providers: [
    ObjectStorage,
    AttachmentCleanup,
    AgentRunProcessor,
    RunCancellationListener,
    ReplyPublisher,
    SessionRunService,
    SandboxCapacity,
  ],
  imports: [
    BullModule.forRoot({
      connection: redisConfig(),
    }),
    TypeOrmModule.forRoot({ ...postgresOptions(), poolSize: workerConfig().db_pool_size }),
    TypeOrmModule.forFeature([AgentMessage]),
    BullModule.registerQueue({ name: AGENT_RUN_QUEUE }, { name: ATTACHMENT_CLEANUP_QUEUE }),
  ],
})
export class AppModule {}
