import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AGENT_RUN_QUEUE } from '@yt-agent/queue';
import { AgentRunProcessor } from './agent-run.processor';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentMessage, postgresOptions } from '@yt-agent/database';

import { SessionRunService } from './session-run.service';

@Module({
  providers: [AgentRunProcessor, SessionRunService],
  imports: [
    BullModule.forRoot({
      connection: {
        host: process.env.REDIS_HOST ?? '127.0.0.1',
        port: Number(process.env.REDIS_PORT ?? 6379),
      },
    }),
    TypeOrmModule.forRootAsync({ useFactory: postgresOptions }),
    TypeOrmModule.forFeature([AgentMessage]),
    BullModule.registerQueue({ name: AGENT_RUN_QUEUE }),
  ],
})
export class AppModule {}
