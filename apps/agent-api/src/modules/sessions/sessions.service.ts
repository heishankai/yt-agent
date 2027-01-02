import { randomUUID } from 'node:crypto';
import { ObjectStorage } from '@yt-agent/storage';
import { Readable } from 'node:stream';
import { parseAttachments, matchesType, isOffice } from './attachments';
import {
  ServiceUnavailableException,
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MEMORY_LIMIT } from '@yt-agent/constants';
import {
  lockMemories,
  AgentMemory,
  AgentSession,
  AgentMessage,
  stageAttachments,
  bindAttachments,
} from '@yt-agent/database';
import type {
  PersonalMemory,
  MessageAttachment,
  ModelUsage,
  AttachmentUpload,
  TokenUsage,
  TurnUsage,
} from '@yt-agent/types';
import { IsNull, Repository } from 'typeorm';
import { JobsService } from '../jobs/jobs.service';

type SessionOwner = Pick<AgentSession, 'tenant_id' | 'principal_id'>;

const usageFields = `reply_message_id, provider, model_id, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, total_tokens, context_tokens, context_window, auto_compaction, created_at`;

function totalUsage(rows: TokenUsage[]): TokenUsage {
  const total = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 0 };
  for (const row of rows) {
    total.input_tokens += row.input_tokens;
    total.output_tokens += row.output_tokens;
    total.cache_read_tokens += row.cache_read_tokens;
    total.cache_write_tokens += row.cache_write_tokens;
    total.total_tokens += row.total_tokens;
  }
  return total;
}

@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @InjectRepository(AgentMessage)
    private readonly messages: Repository<AgentMessage>,
    private readonly jobs: JobsService,
    private readonly storage: ObjectStorage,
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

  listMemories(owner: SessionOwner): Promise<PersonalMemory[]> {
    return this.sessions.manager.find(AgentMemory, {
      select: { id: true, content: true },
      where: owner,
      order: { created_at: 'ASC', id: 'ASC' },
      take: MEMORY_LIMIT.count,
    });
  }

  async deleteMemory(id: string, owner: SessionOwner) {
    await this.sessions.manager.delete(AgentMemory, { ...owner, id });
  }

  /** 仅允许撤销原回复写入的当前版本，不能覆盖其他聊天后续的修改。 */
  async undoMemory(session_id: string, message_id: string, owner: SessionOwner) {
    await this.sessions.manager.transaction(async (tx) => {
      await lockMemories(tx, owner);
      const [current] = await tx.query<Pick<AgentMemory, 'id' | 'previous_content'>[]>(
        `SELECT a.id, a.previous_content FROM agent.memories a
         JOIN agent.messages m ON m.id=a.source_message_id
         JOIN agent.sessions s ON s.id=m.session_id
         WHERE m.session_id=$1 AND m.id=$2 AND s.tenant_id=$3 AND s.principal_id=$4
           AND a.tenant_id=s.tenant_id AND a.principal_id=s.principal_id
           AND m.execution->'memory_event'->>'id'=a.id::text
         FOR UPDATE OF a`,
        [session_id, message_id, owner.tenant_id, owner.principal_id],
      );
      if (!current) throw new ConflictException('记忆已变更或撤销，请查看最新记忆');
      const memories = tx.getRepository(AgentMemory);
      const content = current.previous_content;
      if (!content || (await memories.existsBy({ ...owner, content }))) {
        await memories.delete({ ...owner, id: current.id });
      } else {
        await memories.update({ ...owner, id: current.id }, { id: randomUUID(), content, previous_content: null });
      }
    });
  }

  /** 仅聚合当前身份的用量，不读取聊天内容或 Pi 快照。 */
  async modelUsage({ tenant_id, principal_id }: SessionOwner) {
    const models = await this.sessions.query<ModelUsage[]>(
      `SELECT provider, model_id, sum(input_tokens)::float8 AS input_tokens,
              sum(output_tokens)::float8 AS output_tokens, sum(cache_read_tokens)::float8 AS cache_read_tokens,
              sum(cache_write_tokens)::float8 AS cache_write_tokens, sum(total_tokens)::float8 AS total_tokens
       FROM agent.token_usage WHERE tenant_id = $1 AND principal_id = $2
       GROUP BY provider, model_id ORDER BY total_tokens DESC, provider, model_id`,
      [tenant_id, principal_id],
    );
    return { total: totalUsage(models), models };
  }

  async sessionUsage(session_id: string, owner: SessionOwner) {
    await this.getById(session_id, owner);
    const turns = await this.sessions.query<TurnUsage[]>(
      `SELECT ${usageFields}
       FROM agent.token_usage WHERE session_id = $1 AND tenant_id = $2 AND principal_id = $3
       ORDER BY created_at, reply_message_id`,
      [session_id, owner.tenant_id, owner.principal_id],
    );
    return { total: totalUsage(turns), turns };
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
   * 当前用户没有该会话时直接返回，重复删除仍然成功。
   * @throws 仍在排队或回复时返回 409。
   */
  async remove(session_id: string, owner: SessionOwner): Promise<void> {
    await this.sessions.manager.transaction(async (tx) => {
      const [session] = await tx.query<{ id: string; running: boolean }[]>(
        `SELECT id, run_expires_at > clock_timestamp() AS running
         FROM agent.sessions WHERE id = $1 AND tenant_id = $2 AND principal_id = $3 FOR UPDATE`,
        [session_id, owner.tenant_id, owner.principal_id],
      );
      if (!session) return;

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
    const session = await this.getById(session_id, owner);
    // 借用会话时间索引，只带回最近一轮的用量，不逐条查询历史用量。
    const load = () =>
      this.messages.query<(AgentMessage & { attachments: MessageAttachment[]; usage: TurnUsage | null })[]>(
        `SELECT m.id, m.session_id, m.role, m.content, m.pi_entry_id, m.created_at, row_to_json(u) AS usage,
          CASE WHEN m.execution ? 'memory_event' AND NOT EXISTS (
            SELECT 1 FROM agent.memories a WHERE a.id=(m.execution->'memory_event'->>'id')::uuid
              AND a.tenant_id=$2 AND a.principal_id=$3
          ) THEN m.execution - 'memory_event' ELSE m.execution END AS execution,
          (SELECT name FROM agent.message_attachments WHERE id=m.reference_id AND session_id=m.session_id) AS reference_name,
          ARRAY(SELECT json_build_object('id', a.id, 'name', a.name, 'mime_type', a.mime_type, 'size', a.size)
                FROM agent.message_attachments a WHERE a.message_id = m.id ORDER BY a.position) AS attachments
       FROM agent.messages m
       LEFT JOIN (
         SELECT ${usageFields} FROM agent.token_usage
         WHERE session_id=$1 AND tenant_id=$2 AND principal_id=$3
         ORDER BY created_at DESC LIMIT 1
       ) u ON u.reply_message_id=m.id
       WHERE m.session_id = $1 ORDER BY m.created_at, m.id`,
        [session.id, owner.tenant_id, owner.principal_id],
      );
    const messages = await load();
    const last = messages.at(-1);
    if (last?.role !== 'user' || last.pi_entry_id) return messages;

    const run = await this.jobs.findRun(session.id, last.id);
    // 查询队列时可能刚好完成，此时以最新落库结果为准。
    if (run?.completed) return load();
    if (run) Object.assign(last, { run });
    return messages;
  }

  async prepareUploads(session_id: string, owner: SessionOwner, input: unknown): Promise<AttachmentUpload[]> {
    const files = parseAttachments(input);
    const session = await this.getById(session_id, owner);
    const uploads = files.map((file) => {
      const id = randomUUID();
      return { ...file, id, session_id: session.id, object_key: this.storage.key(owner.tenant_id, session.id, id) };
    });
    const tickets = await Promise.all(
      uploads.map(async ({ id, object_key, size, mime_type }) => {
        try {
          return { id, ...(await this.storage.upload(object_key, size, mime_type)) };
        } catch {
          throw new ServiceUnavailableException('附件存储暂不可用');
        }
      }),
    );
    await stageAttachments(this.sessions.manager, uploads);
    return tickets;
  }

  async preview(session_id: string, message_id: string, position: number, owner: SessionOwner) {
    const file = await this.attachmentFile(session_id, message_id, position, owner);
    return file.object_key ? this.storage.stream(file.object_key) : Readable.from([file.data]);
  }

  async attachment(session_id: string, message_id: string, position: number, owner: SessionOwner) {
    const file = await this.attachmentFile(session_id, message_id, position, owner);
    return file.object_key ? { url: await this.storage.accessUrl(file.object_key) } : file;
  }

  private async attachmentFile(session_id: string, message_id: string, position: number, owner: SessionOwner) {
    const [file] = await this.messages.query<{ object_key: string | null; data: Buffer; mime_type: string }[]>(
      `SELECT a.object_key, a.data, a.mime_type FROM agent.message_attachments a
       JOIN agent.sessions s ON s.id = a.session_id
       WHERE s.id = $1 AND s.tenant_id = $2 AND s.principal_id = $3 AND a.message_id = $4 AND a.position = $5`,
      [session_id, owner.tenant_id, owner.principal_id, message_id, position],
    );
    if (!file) throw new NotFoundException('附件不存在');
    return file;
  }

  /** Office 仅取文件尾部，普通文本全量验证，其他类型仅读取开头。等待 OSS 时不占用数据库事务。 */
  private async verifyUploads(session_id: string, owner: SessionOwner, ids: string[]) {
    const files = await this.sessions.query<(MessageAttachment & { object_key: string })[]>(
      `SELECT a.name,a.mime_type,a.size,a.object_key FROM agent.message_attachments a
       JOIN agent.sessions s ON s.id=a.session_id
       WHERE s.id=$1 AND s.tenant_id=$2 AND s.principal_id=$3 AND a.id=ANY($4::uuid[])
         AND a.expires_at>now()`,
      [session_id, owner.tenant_id, owner.principal_id, ids],
    );
    if (files.length !== ids.length) throw new BadRequestException('附件不存在、已过期或已使用');
    parseAttachments(files);
    await Promise.all(
      files.map(async ({ object_key, size, mime_type }) => {
        try {
          if ((await this.storage.size(object_key)) === size) {
            const sample = isOffice(mime_type)
              ? await this.storage.tail(object_key, Math.min(size, 512 * 1024))
              : await this.storage.get(object_key, mime_type === 'text/plain' ? size : Math.min(size, 4096));
            if (matchesType(sample, mime_type, size)) return;
          }
        } catch {
          throw new ServiceUnavailableException('无法读取上传的附件，请重新发送');
        }
        throw new BadRequestException('附件大小或格式不符，请检查文件是否完整、未加密且扩展名正确');
      }),
    );
  }

  async saveUserMessage(
    session_id: string,
    owner: SessionOwner,
    prompt: string,
    ids: string[] = [],
    reference_id?: string,
  ): Promise<AgentMessage> {
    const content = prompt.trim();
    if (!content) throw new BadRequestException('prompt 不能为空');
    if (ids.length) await this.verifyUploads(session_id, owner, ids);

    return this.sessions.manager.transaction(async (tx) => {
      const [message] = await tx.query<AgentMessage[]>(
        `INSERT INTO agent.messages(session_id,role,content,reference_id)
         SELECT id,'user',$4,$5 FROM agent.sessions
         WHERE id=$1 AND tenant_id=$2 AND principal_id=$3
           AND ($5::uuid IS NULL OR EXISTS (
             SELECT 1 FROM agent.message_attachments a JOIN agent.messages m ON m.id=a.message_id
             WHERE a.id=$5 AND a.session_id=$1 AND m.session_id=$1 AND m.pi_entry_id IS NOT NULL AND a.expires_at IS NULL
           ))
         FOR KEY SHARE RETURNING *`,
        [session_id, owner.tenant_id, owner.principal_id, content, reference_id ?? null],
      );
      if (!message) throw new NotFoundException(reference_id ? '引用文件不可用' : '会话不存在');
      if (!(await bindAttachments(tx, session_id, message.id, ids)))
        throw new ConflictException('附件已过期或已被使用');
      return message;
    });
  }
}
