import 'reflect-metadata';
import { DataSource } from 'typeorm';
import {
  CreateAgentSessions1797141993326,
  CreateAgentMessages1797176090085,
  CreatePiSessionTree1797227390892,
  LinkMessagesToPiEntries1797228106396,
  TrackMessageBranch1797230165186,
  LinearChatSessions1797296400000,
  ChatRunLease1797350677000,
  TokenUsage1798100000000,
  MessageAttachments1798200000000,
  OssAttachments1798210000000,
  MessageExecution1798450000000,
  MessageReference1798550000000,
  PersonalMemories1798600000000,
  MemoryUndo1798700000000,
  UsageCompaction1798800000000,
} from '@yt-agent/database';
import { databaseOptions } from './options';

/**
 * 为 TypeORM 命令行注册迁移，与 API 共用 PostgreSQL 连接配置。
 */
export const AppDataSource = new DataSource({
  ...databaseOptions(),
  migrations: [
    CreateAgentSessions1797141993326,
    CreateAgentMessages1797176090085,
    CreatePiSessionTree1797227390892,
    LinkMessagesToPiEntries1797228106396,
    TrackMessageBranch1797230165186,
    LinearChatSessions1797296400000,
    ChatRunLease1797350677000,
    TokenUsage1798100000000,
    MessageAttachments1798200000000,
    OssAttachments1798210000000,
    MessageExecution1798450000000,
    MessageReference1798550000000,
    PersonalMemories1798600000000,
    MemoryUndo1798700000000,
    UsageCompaction1798800000000,
  ],
});
