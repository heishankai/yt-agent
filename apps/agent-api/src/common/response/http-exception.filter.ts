import { Catch, HttpException, HttpStatus, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { ApiResponse } from '@yt-agent/types';

function getClientMessage(exception: HttpException): string {
  const response = exception.getResponse();

  if (typeof response === 'string') return response;
  if (!('message' in response)) return '请求失败';

  const { message } = response;
  if (typeof message === 'string') return message;
  if (Array.isArray(message)) return message.join('；');

  return '请求失败';
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const status = error instanceof HttpException ? error.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      error instanceof HttpException && status < 500 ? getClientMessage(error) : '服务暂时不可用，请稍后重试';

    if (status >= 500) {
      this.logger.error(error instanceof Error ? error.stack : '未知服务器错误');
    }

    const body: ApiResponse<null> = { code: status, data: null, message, success: false };
    const reply = host.switchToHttp().getResponse();
    this.adapterHost.httpAdapter.reply(reply, body, status);
  }
}
