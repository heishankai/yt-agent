import { Controller, Get, HttpCode, HttpStatus, Param, Post, BadRequestException, Body } from '@nestjs/common';
import { JobsService, selectProvider } from './jobs.service';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  /**
   * 发送 ping 任务
   * @returns
   */
  @Post('ping')
  @HttpCode(HttpStatus.ACCEPTED)
  ping() {
    return this.jobsService.submitPing();
  }

  /**
   * 提交模型任务
   * @param prompt
   * @returns
   */
  @Post('prompt')
  @HttpCode(HttpStatus.ACCEPTED)
  submitPrompt(@Body('prompt') prompt: unknown, @Body('provider') provider: unknown) {
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new BadRequestException('prompt 不能为空');
    }

    return this.jobsService.submitPrompt({ prompt, provider: selectProvider(provider) });
  }

  /**
   * 获取任务状态
   * @param job_id
   * @returns
   */
  @Get(':job_id')
  getJob(@Param('job_id') job_id: string) {
    return this.jobsService.getJob(job_id);
  }
}
