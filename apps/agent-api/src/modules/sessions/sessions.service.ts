import { ConflictException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { AgentSession, AgentMessage } from '@yt-agent/database';
import { IsNull, Repository } from 'typeorm';
import { JobsService } from '../jobs/jobs.service';

type SessionOwner = Pick<AgentSession, 'tenant_id' | 'principal_id'>;

@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @InjectRepository(AgentMessage)
    private readonly messages: Repository<AgentMessage>,
    private readonly jobs: JobsService,
  ) {}

  /**
   * 为指定租户下的身份创建会话。
   * @param owner 会话归属，包含 tenant_id 和 principal_id。
   * @returns 已保存的会话，包含数据库生成的 ID、标题和创建时间。
   */
  async create({ tenant_id, principal_id }: SessionOwner): Promise<AgentSession> {
    const session = this.sessions.create({ tenant_id, principal_id });
    return this.sessions.save(session);
  }

  /**
   * 查询指定租户下当前身份最近创建的 20 条会话。
   * @param owner 会话归属，包含 tenant_id 和 principal_id。
   * @returns 按创建时间倒序排列的会话列表。
   */
  list({ tenant_id, principal_id }: SessionOwner): Promise<AgentSession[]> {
    return this.sessions.find({
      where: { tenant_id, principal_id },
      order: { created_at: 'DESC', id: 'DESC' },
      take: 20,
    });
  }

  /**
   * 返回当前用户的最近聊天，每个会话对应一条记录。
   * @param owner 当前租户和身份。
   * @returns 每条聊天的标题和会话 ID。
   */
  listChats({ tenant_id, principal_id }: SessionOwner) {
    return this.sessions.query<Array<{ session_id: string; title: string }>>(
      `
      SELECT s.id AS session_id,
        CASE WHEN s.title = '新会话' THEN COALESCE((
          SELECT left(m.content, 28) FROM agent.messages m
          WHERE m.session_id = s.id AND m.role = 'user'
          ORDER BY m.created_at, m.id LIMIT 1
        ), s.title) ELSE s.title END AS title
      FROM agent.sessions s
      WHERE s.tenant_id = $1 AND s.principal_id = $2
      ORDER BY s.created_at DESC, s.id DESC LIMIT 20
    `,
      [tenant_id, principal_id],
    );
  }

  /**
   * 按 ID 查询属于当前身份的会话。
   * @param session_id 会话 ID。
   * @param owner 当前租户和身份标识。
   * @returns 匹配的会话记录。
   */
  async getById(session_id: string, { tenant_id, principal_id }: SessionOwner): Promise<AgentSession> {
    const session = await this.sessions.findOneBy({
      id: session_id,
      tenant_id,
      principal_id,
    });

    if (!session) {
      throw new NotFoundException('会话不存在');
    }

    return session;
  }

  /**
   * 提交和重试都要在入队前确认会话仍然存在，直到入队结束才允许删除。
   * @param session_id 目标会话 ID。
   * @param owner 当前租户和用户。
   * @param enqueue 提交任务的操作，使用数据库返回的规范化会话 ID。
   * @returns BullMQ 任务编号。
   */
  enqueueRun<T>(session_id: string, owner: SessionOwner, enqueue: (id: string) => Promise<T>): Promise<T> {
    return this.sessions.manager.transaction(async (tx) => {
      // KEY SHARE 与 Worker 的 NO KEY UPDATE 兼容，不会让刚入队的任务因锁冲突回队。
      const session = await tx.findOne(AgentSession, {
        where: { id: session_id, ...owner },
        select: { id: true },
        lock: { mode: 'for_key_share' },
      });
      if (!session) throw new NotFoundException('会话不存在');
      return enqueue(session.id);
    });
  }

  /**
   * 在同一事务中删除聊天、业务消息和 Pi 上下文。
   * @param session_id 目标会话 ID。
   * @param owner 当前租户和用户。
   * @throws 会话不可见时返回 404，仍在排队或回复时返回 409。
   */
  async remove(session_id: string, owner: SessionOwner): Promise<void> {
    await this.sessions.manager.transaction(async (tx) => {
      const [session] = await tx.query<{ id: string; running: boolean }[]>(
        `SELECT id, run_expires_at > clock_timestamp() AS running
         FROM agent.sessions WHERE id = $1 AND tenant_id = $2 AND principal_id = $3 FOR UPDATE`,
        [session_id, owner.tenant_id, owner.principal_id],
      );
      if (!session) throw new NotFoundException('会话不存在');

      // 已完成的提问都有 Pi 节点。仅未关联时才需要区分排队任务和已失败的任务。
      const pending = await tx.existsBy(AgentMessage, { session_id, role: 'user', pi_entry_id: IsNull() });
      if (session.running || (pending && (await this.jobs.hasPendingRun(session.id)))) {
        throw new ConflictException('该聊天正在排队或回复中，请稍后再删除');
      }

      await tx.delete(AgentMessage, { session_id });
      await tx.query('DELETE FROM agent.session_entries WHERE session_id = $1', [session_id]);
      await tx.delete(AgentSession, session.id);
    });
  }

  async listMessages(session_id: string, owner: SessionOwner) {
    await this.getById(session_id, owner);
    return this.messages.find({
      where: { session_id },
      order: { created_at: 'ASC', id: 'ASC' },
    });
  }

  /**
   * 在当前用户的会话中保存一条提问。
   * @param session_id 会话 ID。
   * @param owner 当前租户和用户身份。
   * @param prompt 用户输入的问题。
   * @returns 已保存的用户消息，包含消息 ID 和创建时间。
   */
  async saveUserMessage(session_id: string, owner: SessionOwner, prompt: string): Promise<AgentMessage> {
    const content = prompt.trim();
    if (!content) {
      throw new BadRequestException('prompt 不能为空');
    }

    // 把归属校验和保存合成一条语句，避免并发删除导致外键冲突。
    const [message] = await this.messages.query<AgentMessage[]>(
      `INSERT INTO agent.messages (session_id, role, content)
       SELECT id, 'user', $4 FROM agent.sessions
       WHERE id = $1 AND tenant_id = $2 AND principal_id = $3 FOR KEY SHARE
       RETURNING *`,
      [session_id, owner.tenant_id, owner.principal_id, content],
    );
    if (!message) throw new NotFoundException('会话不存在');
    return message;
  }
}
