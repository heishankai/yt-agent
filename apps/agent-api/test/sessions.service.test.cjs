const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AgentSession, AgentMessage } = require('@yt-agent/database');
const { AppDataSource } = require('../dist/database/data-source.js');
const { parseAttachments, matchesType, attachmentIds } = require('../dist/modules/sessions/attachments.js');
const { SessionsService } = require('../dist/modules/sessions/sessions.service.js');

test('创建会话后仅所属租户下的创建者能按 ID 读回会话和默认值', async (t) => {
  await AppDataSource.initialize();
  const runner = AppDataSource.createQueryRunner();

  // 即使断言失败，也会回滚本次测试写入的会话并关闭连接。
  t.after(async () => {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
      await AppDataSource.destroy();
    }
  });

  await runner.startTransaction();
  const sessions = runner.manager.getRepository(AgentSession);
  const messages = runner.manager.getRepository(AgentMessage);
  const data = Buffer.from('运费,123');
  const storage = {
    key: (_, session, id) => 'test/' + session + '/' + id,
    upload: async () => ({ url: 'https://example.invalid/put', headers: {} }),
    size: async () => data.length,
    get: async () => data,
    stream: t.mock.fn(async () => require('node:stream').Readable.from([data])),
    accessUrl: async () => 'https://example.invalid/get',
  };
  const service = new SessionsService(sessions, messages, { findRun: async () => undefined }, storage);

  const owner = { tenant_id: 'test-tenant', principal_id: 'test-user' };
  const created = await service.create(owner);
  assert.ok(created.id);

  const saved = await service.getById(created.id, owner);
  assert.equal(saved.id, created.id);
  assert.equal(saved.tenant_id, owner.tenant_id);
  assert.equal(saved.principal_id, owner.principal_id);
  assert.equal(saved.title, '新会话');
  assert.ok(saved.created_at instanceof Date);

  await assert.rejects(() => service.getById(created.id, { ...owner, principal_id: 'other-user' }), {
    status: 404,
    message: '会话不存在',
  });
  await assert.rejects(() => service.getById(created.id, { ...owner, tenant_id: 'other-tenant' }), {
    status: 404,
    message: '会话不存在',
  });

  await assert.rejects(
    () => service.saveUserMessage(created.id, { ...owner, principal_id: 'other-user' }, '越权提问'),
    {
      status: 404,
      message: '会话不存在',
    },
  );

  const message = await service.saveUserMessage(created.id, owner, '  你好  ');
  const history = await service.listMessages(created.id, owner);

  assert.equal(history.length, 1);
  assert.equal(history[0].id, message.id);
  assert.equal(history[0].session_id, created.id);
  assert.equal(history[0].role, 'user');
  assert.equal(history[0].content, '你好');

  const [ticket] = await service.prepareUploads(created.id, owner, [{ name: '运费.csv', size: data.length }]);
  const other = await service.create(owner);
  await assert.rejects(service.saveUserMessage(other.id, owner, '分析', [ticket.id]), { status: 400 });
  const question = await service.saveUserMessage(created.id, owner, '分析', [ticket.id]);
  await assert.rejects(service.saveUserMessage(created.id, owner, '重复使用', [ticket.id]), { status: 400 });
  const row = (await service.listMessages(created.id, owner)).find((item) => item.id === question.id);
  assert.deepEqual(row.attachments, [{ id: ticket.id, name: '运费.csv', mime_type: 'text/csv', size: data.length }]);
  assert.deepEqual(await service.attachment(created.id, question.id, 0, owner), { url: 'https://example.invalid/get' });
  await assert.rejects(service.attachment(created.id, question.id, 0, { ...owner, principal_id: 'other' }), {
    status: 404,
  });
  await assert.rejects(service.attachment(created.id, message.id, 0, owner), { status: 404 });

  const execution = {
    status: 'completed',
    duration_ms: 120,
    tools: [{ tool_call_id: 'a', label: '执行代码', status: 'completed', duration_ms: 90 }],
  };
  const reply = await messages.save({ session_id: created.id, role: 'assistant', content: '已生成', execution });
  const file = { name: '汇总.xlsx', mime_type: 'application/octet-stream', size: 1024 };
  await runner.query(
    `INSERT INTO agent.message_attachments(session_id,message_id,position,name,mime_type,size,object_key)
     VALUES ($1,$2,0,$3,$4,$5,'test/output')`,
    [created.id, reply.id, file.name, file.mime_type, file.size],
  );
  const result = (await service.listMessages(created.id, owner)).find((item) => item.id === reply.id);
  const reference = result.attachments[0].id;
  assert.ok(reference);
  assert.deepEqual(result.attachments, [{ ...file, id: reference }]);
  await assert.rejects(service.preview(created.id, reply.id, 0, { ...owner, principal_id: 'other' }), { status: 404 });
  assert.equal(storage.stream.mock.callCount(), 0);
  const stream = await service.preview(created.id, reply.id, 0, owner);
  assert.deepEqual(await stream.toArray(), [data]);
  assert.deepEqual(storage.stream.mock.calls[0].arguments, ['test/output']);
  await assert.rejects(service.saveUserMessage(created.id, owner, '继续', [], reference), { status: 404 });
  await runner.query('INSERT INTO agent.session_entries(session_id,payload) VALUES($1,$2)', [
    created.id,
    {
      id: 'published',
      parentId: null,
      type: 'message',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [], timestamp: Date.now() },
    },
  ]);
  await messages.update(reply.id, { pi_entry_id: 'published' });
  await assert.rejects(service.saveUserMessage(other.id, owner, '继续', [], reference), { status: 404 });
  const next = await service.saveUserMessage(created.id, owner, '继续', [], reference);
  const referenced = (await service.listMessages(created.id, owner)).find((item) => item.id === next.id);
  assert.equal(referenced.reference_name, file.name);
  assert.deepEqual(referenced.attachments, []);
  assert.deepEqual(result.execution, execution);
  storage.accessUrl = t.mock.fn(async () => 'https://example.invalid/output');
  await assert.rejects(service.attachment(other.id, reply.id, 0, owner), { status: 404 });
  await assert.rejects(service.attachment(created.id, reply.id, 0, { ...owner, tenant_id: 'other' }), { status: 404 });
  assert.equal(storage.accessUrl.mock.callCount(), 0);
  assert.deepEqual(await service.attachment(created.id, reply.id, 0, owner), { url: 'https://example.invalid/output' });
  assert.deepEqual(storage.accessUrl.mock.calls[0].arguments, ['test/output']);
});

test('排队、延迟、执行和重试中的聊天不可删除，失败后可删除', async (t) => {
  const { randomUUID } = require('node:crypto');
  const { Queue, Worker, UnrecoverableError } = require('bullmq');
  const { JobsService } = require('../dist/modules/jobs/jobs.service.js');
  const connection = { host: process.env.REDIS_HOST ?? '127.0.0.1', port: Number(process.env.REDIS_PORT ?? 6379) };
  const name = 'delete-test-' + randomUUID();
  const queue = new Queue(name, { connection });
  const worker = new Worker(name, null, { connection, autorun: false });
  const jobs = new JobsService(queue);
  const db = await AppDataSource.initialize();
  const sessions = new SessionsService(db.getRepository(AgentSession), db.getRepository(AgentMessage), jobs);
  const owner = { tenant_id: randomUUID(), principal_id: randomUUID() };
  const { id } = await sessions.create(owner);
  t.after(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await db.manager.delete(AgentMessage, { session_id: id });
    await db.manager.delete(AgentSession, id);
    await db.destroy();
  });
  const user = await sessions.saveUserMessage(id, owner, '测试');
  const busy = () => assert.rejects(sessions.remove(id, owner), { status: 409 });
  const { job_id } = await sessions.enqueueRun(id, owner, (session_id) =>
    jobs.submitPrompt({ session_id, user_message_id: user.id, reply_message_id: randomUUID(), prompt: user.content }),
  );
  const currentRun = async () => (await sessions.listMessages(id, owner)).at(-1).run;
  assert.deepEqual(await currentRun(), { job_id, provider: 'qwen', stopping: false });
  await busy();
  const active = await worker.getNextJob('first', { block: false });
  assert.deepEqual(await currentRun(), { job_id, provider: 'qwen', stopping: false });
  await busy();
  await active.moveToDelayed(Date.now() + 60000, 'first');
  assert.deepEqual(await currentRun(), { job_id, provider: 'qwen', stopping: false });
  await busy();
  await active.promote();
  const retry = await worker.getNextJob('retry', { block: false });
  await retry.moveToFailed(new UnrecoverableError('测试失败'), 'retry', false);
  await sessions.enqueueRun(id, owner, (session_id) => jobs.retryRun(job_id, session_id));
  await busy();
  const last = await worker.getNextJob('last', { block: false });
  await last.moveToFailed(new UnrecoverableError('测试失败'), 'last', false);
  assert.equal(await currentRun(), undefined);
  assert.equal((await sessions.listMessages(id, owner)).length, 1);
  await sessions.remove(id, owner);
  await assert.rejects(
    sessions.enqueueRun(id, owner, () => jobs.retryRun(job_id, id)),
    { status: 404 },
  );
  assert.equal(await queue.getJobState(job_id), 'failed');
});

test('按原始字节累计附件大小，图片和文本分别提示超限原因', () => {
  const files = Array(5).fill({ name: '截图.png', size: 10 * 1024 * 1024 });
  const text = { name: '说明.txt', size: 1 };
  assert.equal(parseAttachments(files).length, 5);
  assert.throws(() => parseAttachments([...files, text]), /附件合计不能超过 50 MB/);
  const csv = { name: '清单.csv', size: 50 * 1024 * 1024 };
  assert.equal(parseAttachments([csv]).length, 1);
  assert.throws(() => parseAttachments([{ ...text, size: 128 * 1024 }, text]), /文本附件合计不能超过 128 KB/);
});

test('拒绝不支持的格式、伪造内容和重复附件 ID', () => {
  const file = { name: 'a.txt', size: 1 };
  for (const files of [
    Array(9).fill(file),
    [{ ...file, name: 'fake.exe' }],
    [{ ...file, size: 0 }],
    [{ name: 'a.txt', data: 'YQ==' }],
  ]) {
    assert.throws(() => parseAttachments(files), { status: 400 });
  }
  assert.equal(matchesType(Buffer.from('fake'), 'image/png'), false);
  assert.equal(matchesType(Buffer.from([0xff]), 'text/plain'), false);
  assert.equal(matchesType(Buffer.from([0]), 'text/plain'), false);
  const id = require('node:crypto').randomUUID();
  for (const ids of [[id, id], [file], ['bogus']]) assert.throws(() => attachmentIds(ids), { status: 400 });
});

test('按 Office 中央目录区分工作簿、文档和演示文稿，拒绝扩展名不匹配的上传', () => {
  const formats = { xlsx: 'xl/workbook.xml', docx: 'word/document.xml', pptx: 'ppt/presentation.xml' };
  for (const [ext, part] of Object.entries(formats)) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(part.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt32LE(header.length + part.length, 12);
    const directory = Buffer.concat([header, Buffer.from(part), end]);
    for (const type of Object.keys(formats)) {
      const [file] = parseAttachments([{ name: '合同.' + type.toUpperCase(), size: directory.length }]);
      assert.equal(matchesType(directory, file.mime_type), ext === type);
      assert.equal(matchesType(Buffer.from('PK\x03\x04'), file.mime_type), false);
    }
  }
  assert.ok(matchesType(Buffer.from('%PDF-1.6'), 'application/pdf'));
  assert.equal(matchesType(Buffer.from('任意内容'), 'application/pdf'), false);
  assert.throws(() => parseAttachments([{ name: '宏.xlsm', size: 123 }]), { status: 400 });
});

test('表格头按 UTF-8 检查，采样截断中文不会误判', () => {
  const prefix = Buffer.from('订单').subarray(0, 5);
  for (const type of ['text/csv', 'text/tab-separated-values']) {
    assert.ok(matchesType(prefix, type, 8000));
    assert.equal(matchesType(prefix, type), false);
    assert.equal(matchesType(Buffer.from([0xff]), type, 8000), false);
    assert.equal(matchesType(Buffer.from('PK\x03\x04\x00'), type), false);
  }
});

test('自动记忆按身份隔离，旧消息不能撤销后续版本，修改可还原', async (t) => {
  const { saveMemory } = require('@yt-agent/database');
  const { MEMORY_LIMIT } = require('@yt-agent/constants');
  await AppDataSource.initialize();
  const runner = AppDataSource.createQueryRunner();
  t.after(async () => {
    await runner.rollbackTransaction();
    await runner.release();
    await AppDataSource.destroy();
  });
  await runner.startTransaction();
  const tx = runner.manager;
  const messages = tx.getRepository(AgentMessage);
  const service = new SessionsService(tx.getRepository(AgentSession), messages);
  const owner = { tenant_id: crypto.randomUUID(), principal_id: crypto.randomUUID() };
  const { id: session_id } = await service.create(owner);
  const save = async (change) => {
    const id = crypto.randomUUID();
    const memory_event = await saveMemory(tx, owner, id, change, MEMORY_LIMIT.count);
    if (!memory_event) return;
    await messages.save({
      id,
      session_id,
      role: 'assistant',
      content: '收到',
      execution: { memory_event, status: 'completed', tools: [], duration_ms: 1 },
    });
    return id;
  };
  const list = () => service.listMemories(owner);
  const add = { action: 'add', content: '报表按周汇总' };
  const first = await save(add);
  const [original] = await list();
  assert.equal(await save(add), undefined);
  for (const scope of [
    { ...owner, tenant_id: 'other' },
    { ...owner, principal_id: 'other' },
  ]) {
    assert.deepEqual(await service.listMemories(scope), []);
    await service.deleteMemory(original.id, scope);
    await assert.rejects(service.undoMemory(session_id, first, scope), { status: 409 });
  }
  const edit = { action: 'edit', id: original.id, content: '报表按月汇总' };
  const second = await save(edit);
  assert.equal((await list())[0].content, edit.content);
  assert.equal(await save({ ...edit, content: '按季度汇总' }), undefined);
  await assert.rejects(service.undoMemory(session_id, first, owner), { status: 409 });
  const history = await service.listMessages(session_id, owner);
  assert.equal(history.find((m) => m.id === first).execution.memory_event, undefined);
  assert.equal(history.find((m) => m.id === second).execution.memory_event.action, 'saved');
  await service.undoMemory(session_id, second, owner);
  const [restored] = await list();
  assert.equal(restored.content, original.content);
  assert.notEqual(restored.id, original.id);
  await assert.rejects(service.undoMemory(session_id, second, owner), { status: 409 });
  await service.deleteMemory(restored.id, owner);
  assert.deepEqual(await list(), []);
  await runner.query(
    'INSERT INTO agent.memories(tenant_id,principal_id,content,source_message_id) SELECT $1,$2,i::text,$3 FROM generate_series(1,$4::int) i',
    [owner.tenant_id, owner.principal_id, first, MEMORY_LIMIT.count],
  );
  assert.equal(await save(add), undefined);
  assert.equal((await list()).length, MEMORY_LIMIT.count);
});
