import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { databaseOptions } from './options';

/**
 * 建立 API 到 PostgreSQL 的连接，供业务模块使用。
 */
@Module({
  imports: [TypeOrmModule.forRootAsync({ useFactory: databaseOptions })],
})
export class DatabaseModule {}
