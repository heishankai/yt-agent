import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { modelConfig } from '@yt-agent/config';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  modelConfig();
  const app = await NestFactory.createApplicationContext(AppModule);
  app.enableShutdownHooks();

  Logger.log('Worker 应用上下文已初始化', 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
