import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { apiPort } from '@yt-agent/config';
import { API_PREFIX } from '@yt-agent/constants';
import { AppModule } from './app.module';

async function bootstrap() {
  const port = apiPort();
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  app.setGlobalPrefix(API_PREFIX);

  await app.listen(port, '127.0.0.1');
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
