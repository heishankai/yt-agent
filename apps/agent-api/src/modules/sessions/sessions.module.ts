import { ObjectStorage } from '@yt-agent/storage';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentSession, AgentMessage } from '@yt-agent/database';
import { SessionsService } from './sessions.service';
import { SessionsController } from './sessions.controller';
import { JobsModule } from '../jobs/jobs.module';

/**
 * 注册会话仓储，供本模块的服务读写 agent.sessions。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentSession, AgentMessage]), JobsModule],
  providers: [SessionsService, ObjectStorage],
  controllers: [SessionsController],
})
export class SessionsModule {}
