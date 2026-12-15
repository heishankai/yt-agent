import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { AgentSession, AgentMessage } from '@yt-agent/database';
import { Repository } from 'typeorm';

type SessionOwner = Pick<AgentSession, 'tenant_id' | 'principal_id'>;

@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @InjectRepository(AgentMessage)
    private readonly messages: Repository<AgentMessage>,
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

    await this.getById(session_id, owner);
    const message = this.messages.create({ session_id, role: 'user', content });
    return this.messages.save(message);
  }
}
