import {
  ClassSerializerInterceptor,
  Injectable,
  StreamableFile,
  type ClassSerializerContextOptions,
  type PlainLiteralObject,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ApiResponse } from '@yt-agent/types';

@Injectable()
export class ResponseInterceptor extends ClassSerializerInterceptor {
  constructor(reflector: Reflector) {
    super(reflector);
  }

  override serialize(response: PlainLiteralObject | PlainLiteralObject[], options: ClassSerializerContextOptions) {
    if (response instanceof StreamableFile) {
      return response;
    }

    return {
      code: 0,
      data: super.serialize(response, options) ?? null,
      message: '操作成功',
      success: true,
    } satisfies ApiResponse<unknown>;
  }
}
