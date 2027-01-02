import {
  Controller,
  Res,
  Delete,
  Get,
  Header,
  StreamableFile,
  Post,
  UnauthorizedException,
  Param,
  Query,
  ParseUUIDPipe,
  ParseIntPipe,
  HttpCode,
  BadRequestException,
  HttpStatus,
  Body,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SessionsService } from './sessions.service';
import { attachmentIds } from './attachments';
import { chatModels } from '@yt-agent/config';
import { JobsService, selectProvider } from '../jobs/jobs.service';

@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessionsService: SessionsService,
    private readonly jobsService: JobsService,
  ) {}

  /**
   * 为当前开发身份创建会话。
   * @returns 已保存的会话。
   */
  @Post()
  create() {
    return this.sessionsService.create(this.getOwner());
  }

  /**
   * 查询当前开发身份的最近会话。
   * @returns 最近创建的会话列表。
   */
  @Get()
  list() {
    return this.sessionsService.list(this.getOwner());
  }

  /**
   * 获取侧栏中可直接打开的聊天记录。
   * @returns 当前用户的聊天列表。
   */
  @Get('chats')
  listChats() {
    return this.sessionsService.listChats(this.getOwner());
  }

  @Get('models')
  listModels() {
    this.getOwner();
    return chatModels();
  }

  @Get('memories')
  memories() {
    return this.sessionsService.listMemories(this.getOwner());
  }

  @Delete('memories/:id')
  deleteMemory(@Param('id', ParseUUIDPipe) id: string) {
    return this.sessionsService.deleteMemory(id, this.getOwner());
  }

  @Post(':session_id/messages/:message_id/memory/undo')
  @HttpCode(HttpStatus.NO_CONTENT)
  undoMemory(
    @Param('session_id', ParseUUIDPipe) session_id: string,
    @Param('message_id', ParseUUIDPipe) message_id: string,
  ) {
    return this.sessionsService.undoMemory(session_id, message_id, this.getOwner());
  }

  @Get('usage')
  modelUsage() {
    return this.sessionsService.modelUsage(this.getOwner());
  }

  @Get(':session_id/usage')
  sessionUsage(@Param('session_id', ParseUUIDPipe) session_id: string) {
    return this.sessionsService.sessionUsage(session_id, this.getOwner());
  }

  /**
   * 从服务端配置读取本地开发身份。
   * @returns 当前租户和身份标识。
   */
  private getOwner() {
    const tenant_id = process.env.DEV_TENANT_ID?.trim();
    const principal_id = process.env.DEV_PRINCIPAL_ID?.trim();

    if (process.env.NODE_ENV === 'production' || !tenant_id || !principal_id) {
      throw new UnauthorizedException('缺少可用的会话身份');
    }

    return { tenant_id, principal_id };
  }

  // 旧页面可能仍把子聊天发往原会话地址，提示刷新以免串聊。
  private checkLegacyTarget(session_id: string, previousTarget: unknown) {
    if (
      previousTarget !== undefined &&
      (typeof previousTarget !== 'string' || previousTarget.toLowerCase() !== session_id.toLowerCase())
    ) {
      throw new BadRequestException('请刷新页面并重新打开目标聊天');
    }
  }

  /**
   * 获取当前身份下的一条会话。
   * @param session_id 路径中的会话 ID。
   * @returns 会话详情。
   */
  @Get(':session_id')
  getById(@Param('session_id', ParseUUIDPipe) session_id: string) {
    return this.sessionsService.getById(session_id, this.getOwner());
  }

  /**
   * 删除当前用户的聊天及其全部历史。
   * @param session_id 要删除的会话 ID。
   */
  @Delete(':session_id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('session_id', ParseUUIDPipe) session_id: string) {
    return this.sessionsService.remove(session_id, this.getOwner());
  }

  @Post(':session_id/attachments')
  prepareUploads(@Param('session_id', ParseUUIDPipe) session_id: string, @Body('files') files: unknown) {
    return this.sessionsService.prepareUploads(session_id, this.getOwner(), files);
  }

  /**
   * 保存当前用户的提问，并提交模型任务。
   * @param session_id 当前选中的会话 ID。
   * @param prompt 用户输入的问题。
   * @returns 用于查询模型回复的任务 ID。
   */
  @Post(':session_id/runs')
  @HttpCode(HttpStatus.ACCEPTED)
  async submitRun(
    @Param('session_id', ParseUUIDPipe) session_id: string,
    @Body('prompt') prompt: unknown,
    @Body('provider') provider: unknown,
    @Body('branch_id') previousTarget?: unknown,
    @Body('attachments') files?: unknown,
    @Body('reference_id') reference?: unknown,
  ) {
    const owner = this.getOwner();
    this.checkLegacyTarget(session_id, previousTarget);

    if (typeof prompt !== 'string') {
      throw new BadRequestException('prompt 不能为空');
    }

    const selected = selectProvider(provider);
    const attachments = attachmentIds(files);
    const reference_id = reference === undefined ? undefined : attachmentIds([reference])[0];
    const message = await this.sessionsService.saveUserMessage(session_id, owner, prompt, attachments, reference_id);

    return this.sessionsService.enqueueRun(message.session_id, owner, (id) =>
      this.jobsService.submitPrompt({
        session_id: id,
        provider: selected,
        prompt: message.content,
        ...(attachments.length && { has_attachments: true }),
        user_message_id: message.id,
        reply_message_id: randomUUID(),
      }),
    );
  }

  /**
   * 查询当前用户在指定会话中提交的任务。
   * @param session_id 会话 ID。
   * @param job_id 提交任务时返回的队列任务 ID。
   * @returns 任务状态和模型回复。
   */
  @Get(':session_id/runs/:job_id')
  async getRun(@Param('session_id', ParseUUIDPipe) session_id: string, @Param('job_id') job_id: string) {
    const session = await this.sessionsService.getById(session_id, this.getOwner());
    return this.jobsService.getJob(job_id, session.id);
  }

  /**
   * 订阅当前用户的一轮回复，先校验会话和任务，再打开 SSE 连接。
   * @param session_id 会话 ID。
   * @param job_id 提交问题时返回的任务 ID。
   * @returns 按顺序发送正文预览和任务状态的事件流。
   * @throws 当前身份无权访问会话或任务时返回 404。
   */
  @Get(':session_id/runs/:job_id/stream')
  @Header('Cache-Control', 'no-store, no-transform')
  @Header('X-Accel-Buffering', 'no')
  async streamRun(@Param('session_id', ParseUUIDPipe) session_id: string, @Param('job_id') job_id: string) {
    const session = await this.sessionsService.getById(session_id, this.getOwner());
    const stream = await this.jobsService.openRunStream(job_id, session.id);

    // 项目的全局响应拦截器会直接放行 StreamableFile，保留原始 SSE 格式。
    return new StreamableFile(stream, { type: 'text/event-stream; charset=utf-8' });
  }

  @Post(':session_id/runs/:job_id/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  async cancelRun(@Param('session_id', ParseUUIDPipe) session_id: string, @Param('job_id') job_id: string) {
    const session = await this.sessionsService.getById(session_id, this.getOwner());
    return this.jobsService.cancelRun(job_id, session.id);
  }

  @Post(':session_id/runs/:job_id/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  async retryRun(@Param('session_id', ParseUUIDPipe) session_id: string, @Param('job_id') job_id: string) {
    return this.sessionsService.enqueueRun(session_id, this.getOwner(), (id) => this.jobsService.retryRun(job_id, id));
  }

  @Get(':session_id/messages')
  listMessages(@Param('session_id', ParseUUIDPipe) session_id: string, @Query('branch_id') previousTarget?: unknown) {
    this.checkLegacyTarget(session_id, previousTarget);
    return this.sessionsService.listMessages(session_id, this.getOwner());
  }

  @Get(':session_id/messages/:message_id/attachments/:position/preview')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Disposition', 'attachment')
  async preview(
    @Param('session_id', ParseUUIDPipe) session_id: string,
    @Param('message_id', ParseUUIDPipe) message_id: string,
    @Param('position', ParseIntPipe) position: number,
  ) {
    const file = await this.sessionsService.preview(session_id, message_id, position, this.getOwner());
    return new StreamableFile(file);
  }

  @Get(':session_id/messages/:message_id/attachments/:position')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async attachment(
    @Param('session_id', ParseUUIDPipe) session_id: string,
    @Param('message_id', ParseUUIDPipe) message_id: string,
    @Param('position', ParseIntPipe) position: number,
    @Res() reply: { redirect(url: string, status: number): void; type(mime: string): void; send(buffer: Buffer): void },
  ) {
    const file = await this.sessionsService.attachment(session_id, message_id, position, this.getOwner());
    if ('url' in file) return reply.redirect(file.url, HttpStatus.FOUND);
    reply.type(file.mime_type);
    reply.send(file.data);
  }
}
