import dns from 'node:dns/promises';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Sandbox } from 'e2b';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { sandboxConfig } from '@yt-agent/config';
import { runPromptWithSession } from '../dist/index.js';

/**
 * 通过真实 Pi 会话请求本地 Responses 流，记录每轮最终请求。
 * @param t 测试上下文。
 * @param replies 按请求顺序准备的流式事件。
 * @returns 收到的请求体。
 */
async function mockResponses(t, replies) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(replies[requests.length - 1].map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  process.env.OPENAI_BASE_URL = 'http://127.0.0.1:' + server.address().port + '/v1';
  process.env.OPENAI_API_KEY = 'test';
  delete process.env.OPENAI_MODAL;
  delete process.env.OPENAI_WEB_SEARCH;
  return requests;
}

/**
 * 构造可选搜索及文本事件。
 * @param text 回复正文。
 * @param status 搜索结果状态。
 * @param annotations 网页引用。
 * @returns 模拟的原生事件列表。
 */
function reply(text, status, annotations = []) {
  const call = { type: 'web_search_call', id: 'ws_test', status };
  const message = {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations }],
  };
  const output_index = status ? 1 : 0;
  const events = [];
  if (status) {
    events.push(
      { type: 'response.output_item.added', output_index: 0, item: { ...call, status: 'in_progress' } },
      { type: 'response.web_search_call.searching', item_id: call.id, output_index: 0 },
      { type: 'response.output_item.done', output_index: 0, item: call },
    );
  }
  return [
    ...events,
    { type: 'response.output_item.added', output_index, item: { ...message, content: [] } },
    { type: 'response.output_text.delta', output_index, delta: text },
    ...annotations.map((annotation) => ({ type: 'response.output_text.annotation.added', output_index, annotation })),
    { type: 'response.output_item.done', output_index, item: message },
    { type: 'response.completed', response: { id: 'resp_test', status: 'completed', output: [message] } },
  ];
}

test('原生搜索与沙箱共存，去重进度和引用，保存的来源能用于续聊', async (t) => {
  const source = { type: 'url_citation', url: 'https://example.org/news', title: '公告' };
  const requests = await mockResponses(t, [
    reply('详见[官网](https://example.org/home)', 'completed', [
      source,
      source,
      { ...source, url: 'https://example.org/home' },
      { ...source, url: 'javascript:alert(1)' },
      { ...source, url: 'https://user:secret@example.org/' },
      { ...source, url: 'https://example.org/a(b)', title: '来源](javascript:alert(1))' },
    ]),
    reply('你好'),
  ]);
  const tools = [];
  const create = t.mock.method(Sandbox, 'create', async () => {
    throw new Error('意外创建沙箱');
  });
  const sandbox = { config: sandboxConfig({ FC_SANDBOX_API_KEY: 'local' }) };
  const options = { provider: 'openai', sandbox, onTool: (tool) => tools.push(tool) };
  const result = await runPromptWithSession('查最近的公告', options);
  assert.deepEqual(
    requests[0].tools.filter((tool) => tool.type === 'web_search'),
    [{ type: 'web_search' }],
  );
  assert.equal(requests[0].tool_choice, undefined);
  assert.match(JSON.stringify(requests[0].input), /公开网页检索/);
  assert.match(JSON.stringify(requests[0]), /get_current_time/);
  assert.match(JSON.stringify(requests[0]), /bash/);
  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual(
    tools,
    ['running', 'completed'].map((status) => ({ tool_call_id: 'ws_test', label: '联网搜索', status })),
  );
  assert.equal(result.text.split('https://example.org/news').length, 2);
  assert.equal(result.text.split('https://example.org/home').length, 2);
  assert.match(result.text, /\[公告\]\(https:\/\/example.org\/news\)/);
  assert.match(result.text, /a%28b%29/);
  assert.doesNotMatch(result.text, /\]\(javascript:|secret/);
  const next = await runPromptWithSession('你好', { ...options, previous: result.snapshot });
  assert.match(JSON.stringify(requests[1].input), /example.org\/news/);
  assert.equal(next.text, '你好');
  assert.equal(tools.length, 2);
});

test('搜索失败时只显示失败进度，不伪造来源', async (t) => {
  await mockResponses(t, [reply('检索失败', 'failed')]);
  const statuses = [];
  const result = await runPromptWithSession('联网查询', { provider: 'openai', onTool: (t) => statuses.push(t.status) });
  assert.deepEqual(statuses, ['running', 'failed']);
  assert.equal(result.text, '检索失败');
});

test('关闭搜索时不注入托管工具和检索提示词', async (t) => {
  const requests = await mockResponses(t, [reply('你好')]);
  process.env.OPENAI_WEB_SEARCH = 'false';
  await runPromptWithSession('你好', { provider: 'openai' });
  assert.doesNotMatch(JSON.stringify(requests[0]), /web_search|公开网页检索/);
});

test('千问通过百炼 Responses 搜索，区分检索结果和正文引用，普通续聊不重复搜索', async (t) => {
  const events = reply('已查询公告。', 'completed');
  const call = events.find((event) => event.type === 'response.output_item.done').item;
  call.action = {
    type: 'search',
    sources: [
      { type: 'url', url: 'https://example.org/news' },
      { type: 'url', url: 'https://example.org/news' },
      { type: 'url', url: 'javascript:alert(1)' },
    ],
  };
  events.at(-1).response.output.unshift(call);
  const linked = reply('公告原文 https://example.org/notice', 'completed');
  linked.at(-1).response.output.unshift(call);
  const requests = await mockResponses(t, [events, reply('好的'), linked]);
  process.env.BASE_URL = process.env.OPENAI_BASE_URL;
  process.env.MODAL = 'qwen3.7-plus';
  process.env.API_KEY = 'test';
  process.env.QWEN_WEB_SEARCH = 'true';
  process.env.OPENAI_WEB_SEARCH = 'false';
  const progress = [];
  const options = { provider: 'qwen', onTool: (tool) => progress.push(tool.status) };
  const first = await runPromptWithSession('查最近的公告', options);
  assert.equal(requests[0].model, 'qwen3.7-plus');
  assert.ok(requests[0].input);
  assert.equal(requests[0].tools.filter((tool) => tool.type === 'web_search').length, 1);
  assert.equal(requests[0].tool_choice, undefined);
  assert.match(first.text, /相关搜索结果/);
  assert.equal(first.text.split('https://example.org/news').length, 2);
  assert.doesNotMatch(first.text, /javascript:|参考来源/);
  assert.deepEqual(progress, ['running', 'completed']);
  const next = await runPromptWithSession('谢谢', { ...options, previous: first.snapshot });
  assert.equal(next.text, '好的');
  assert.ok(JSON.stringify(requests[1].input).includes('https://example.org/news'));
  assert.equal(progress.length, 2);
  const last = await runPromptWithSession('给个链接', { ...options, previous: next.snapshot });
  assert.equal(last.text, '公告原文 https://example.org/notice');
});

test('联网制表保留引用，流式消息和持久化回复都与交付文件一致', async (t) => {
  const url = 'https://example.org/danyang';
  const events = reply('', 'completed', [
    { type: 'url_citation', url },
    { type: 'url_citation', url: 'https://example.org/more', title: '补充资料' },
  ]);
  const call = {
    type: 'function_call',
    name: 'publish_file',
    call_id: 'call_sheet',
    id: 'fc_sheet',
    arguments: JSON.stringify({ name: '公告.xlsx' }),
    status: 'completed',
  };
  events.splice(
    -1,
    0,
    { type: 'response.output_item.added', output_index: 2, item: { ...call, arguments: '', status: 'in_progress' } },
    { type: 'response.output_item.done', output_index: 2, item: call },
  );
  events.at(-1).response.output.push(call);
  const requests = await mockResponses(t, [events, reply('陕西 https://example.org/wrong'), reply('下一轮')]);
  const data = Buffer.from('workbook');
  const receipt = {
    digest: createHash('sha256').update(data).digest('hex'),
    rows: [
      [
        ['名称', null],
        ['来源', null],
      ],
      [
        ['丹阳', null],
        ['公告', url],
      ],
    ],
  };
  t.mock.method(Sandbox, 'create', async () => ({
    files: {
      getInfo: async () => ({ size: data.length, type: 'file' }),
      read: async () => new Blob([data]).stream(),
    },
    commands: { run: async () => ({ stdout: JSON.stringify(receipt) }) },
    kill: async () => true,
  }));
  const publish = t.mock.fn(async () => {});
  const sandbox = {
    config: sandboxConfig({ FC_SANDBOX_API_KEY: 'local' }),
    publish,
  };
  const deltas = [];
  const result = await runPromptWithSession('查好公告后整理成可下载的清单', {
    provider: 'openai',
    sandbox,
    onTextDelta: (t) => deltas.push(t),
  });
  assert.equal(publish.mock.callCount(), 1);
  assert.deepEqual(publish.mock.calls[0].arguments, ['公告.xlsx', data]);
  assert.ok(requests[0].include.includes('web_search_call.action.sources'));
  assert.ok(JSON.stringify(requests[1].input).includes(url));
  assert.ok(!requests[1].tools.some((tool) => tool.type === 'web_search'));
  assert.match(result.text, /丹阳/);
  assert.equal(result.text.split(url).length, 2);
  assert.ok(result.text.includes('[补充资料](https://example.org/more)'));
  assert.doesNotMatch(result.text, /陕西|wrong|来源核对|未核实/);
  assert.equal(deltas.join(''), result.text);
  assert.equal(result.snapshot.entries.at(-1).message.content[0].text, result.text);
  await runPromptWithSession('继续搜索', { provider: 'openai', sandbox, previous: result.snapshot });
  assert.ok(requests[2].tools.some((tool) => tool.type === 'web_search'));
});

test('不同问法使用同一组 Pi 工具，模型可以直接回答，无额外分类或沙箱请求', async (t) => {
  const prompts = [
    '你好',
    '现在几点了？',
    '查询这份 Excel 里的异常订单',
    '继续修改之前的报表',
    '请联网查最新公告生成 Excel',
  ];
  const requests = await mockResponses(
    t,
    prompts.map(() => reply('已处理')),
  );
  const create = t.mock.method(Sandbox, 'create', assert.fail);
  const sandbox = {
    config: sandboxConfig({ FC_SANDBOX_API_KEY: 'test' }),
    history: [{ name: '原表.csv', role: 'user', size: 12, load: assert.fail }],
  };
  for (const prompt of prompts) await runPromptWithSession(prompt, { provider: 'openai', sandbox });
  assert.equal(requests.length, prompts.length);
  for (const request of requests) {
    const tools = [...request.tools, ...request.input.flatMap((item) => item.tools ?? [])];
    assert.ok(tools.some((tool) => tool.type === 'web_search'));
    for (const name of ['get_current_time', 'bash', 'import_history_file']) {
      assert.ok(tools.some((tool) => tool.name === name));
    }
    assert.equal(request.tool_choice, undefined);
    assert.deepEqual(request.tools, requests[0].tools);
    assert.doesNotMatch(JSON.stringify(request.input), /先用 web_search 查公开资料|优先按用户指代|本轮只用本地工具/);
  }
  assert.equal(create.mock.callCount(), 0);
});

test('历史清单只随本轮用户输入发送，切换版本不改变工具定义、不污染快照', async (t) => {
  const requests = await mockResponses(t, [
    toolReply('get_current_time', {}, 1),
    reply('已查看'),
    reply('已选定'),
    reply('你好'),
  ]);
  const config = sandboxConfig({ FC_SANDBOX_API_KEY: 'test' });
  const file = { name: '旧版.csv', role: 'user', size: 12, load: assert.fail };
  const latest = { ...file, name: '新版.csv', role: 'assistant' };
  const ask = (history, previous) =>
    runPromptWithSession('查看文件名', {
      provider: 'openai',
      sandbox: { config, history },
      memories: [{ content: '偏好列表' }],
      previous,
    });
  const first = await ask([latest, file]);
  const next = await ask([{ ...file, selected: true }], first.snapshot);
  await ask([], next.snapshot);

  const tools = (request) => [...request.tools, ...request.input.flatMap((item) => item.tools ?? [])];
  const initial = tools(requests[0]);
  assert.equal(initial.at(-1).name, 'import_history_file');
  assert.doesNotMatch(JSON.stringify(initial), /新版|旧版|偏好列表/);
  for (const request of requests.slice(0, 2)) {
    assert.deepEqual(tools(request), initial);
    const text = JSON.stringify(request.input.findLast((item) => item.role === 'user'));
    assert.equal(text.match(/新版.csv/g)?.length, 1);
    assert.match(text, /新版.csv.*旧版.csv/);
    assert.match(text, /偏好列表/);
  }
  assert.deepEqual(tools(requests[2]), initial);
  assert.match(JSON.stringify(requests[2].input), /用户明确选定.*旧版.csv/);
  assert.doesNotMatch(JSON.stringify(requests[2].input), /新版.csv/);
  assert.doesNotMatch(JSON.stringify(next.snapshot), /新版.csv|旧版.csv|偏好列表/);
  assert.doesNotMatch(JSON.stringify(requests[3].input), /新版.csv|旧版.csv/);
});

test('离线要求仅限制本轮网页检索，保留沙箱工具，附件名和正文不改变联网权限', async (t) => {
  const prompts = ['不要联网，查询最新价格', '仅根据附件做分析', 'Do not browse, summarize this'];
  const requests = await mockResponses(
    t,
    [...prompts, '下一轮'].map(() => reply('已处理')),
  );
  const sandbox = { config: sandboxConfig({ FC_SANDBOX_API_KEY: 'test' }) };
  const attachments = [{ name: '不要联网.txt', mime_type: 'text/plain', data: Buffer.from('禁止搜索') }];
  let previous;
  for (const prompt of prompts) {
    const result = await runPromptWithSession(prompt, { provider: 'openai', sandbox, attachments, previous });
    previous = result.snapshot;
    const request = requests.at(-1);
    assert.doesNotMatch(JSON.stringify(request), /web_search|公开网页检索/);
    assert.match(JSON.stringify(request), /bash/);
  }
  await runPromptWithSession('请查一下官网', { provider: 'openai', previous, attachments });
  assert.ok(requests.at(-1).tools.some((tool) => tool.type === 'web_search'));
});

test('询问 Excel 用法时实际搜索但未交付文件，正文仍然流式输出', async (t) => {
  await mockResponses(t, [reply('使用筛选功能', 'completed')]);
  const deltas = [];
  await runPromptWithSession('查一下 Excel 官网的用法', {
    provider: 'openai',
    sandbox: { config: sandboxConfig({ FC_SANDBOX_API_KEY: 'test' }), publish: assert.fail },
    onTextDelta: (text) => deltas.push(text),
  });
  assert.equal(deltas.join(''), '使用筛选功能');
});

test('原生引用只补链接，不访问来源网页，无引用时原样返回正文', async (t) => {
  const source = { type: 'url_citation', url: 'https://example.org/bid', title: '公告' };
  const text = '《运输招标公告》发布日期 2026-12-01，报名截止时间 2026-12-20';
  await mockResponses(t, [reply(text, 'completed', [source]), reply(text, 'completed')]);
  const lookup = t.mock.method(dns, 'lookup', assert.fail);
  const get = t.mock.method(https, 'get', assert.fail);
  const ask = async () => (await runPromptWithSession('查询公告', { provider: 'openai' })).text;
  assert.equal(await ask(), text + '\n\n**参考来源**\n\n- [公告](https://example.org/bid)');
  assert.equal(await ask(), text);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(get.mock.callCount(), 0);
});

function toolReply(name, args, i) {
  const events = reply('');
  const item = {
    type: 'function_call',
    name,
    id: 'fc_' + i,
    call_id: 'call_' + i,
    arguments: JSON.stringify(args),
    status: 'completed',
  };
  events.splice(
    -1,
    0,
    { type: 'response.output_item.added', output_index: 1, item: { ...item, arguments: '', status: 'in_progress' } },
    { type: 'response.output_item.done', output_index: 1, item },
  );
  events.at(-1).response.output.push(item);
  return events;
}

test('办公技能由模型选择，首次请求只发索引，read 只返回所选正文且不启动 FC', async (t) => {
  const create = t.mock.method(Sandbox, 'create', assert.fail);
  const sandbox = { config: sandboxConfig({ FC_SANDBOX_API_KEY: 'test' }), publish: assert.fail };
  const path = '/home/user/skills/word/SKILL.md';
  const requests = await mockResponses(t, [reply('你好'), toolReply('read', { path }, 1), reply('已读取')]);
  for (const prompt of ['你好', '请帮我制作合同文档']) {
    await runPromptWithSession(prompt, { provider: 'openai', sandbox });
  }
  assert.equal(requests.length, 3);
  for (const { input } of requests.slice(0, 2)) {
    const text = JSON.stringify(input);
    for (const name of ['excel', 'word', 'ppt', 'pdf']) {
      assert.ok(text.includes(`/home/user/skills/${name}/SKILL.md`));
    }
    assert.match(text, /<sandbox>/);
    assert.match(text, /<publish>.*publish_file/);
    assert.doesNotMatch(text, /yt-pi-prompt-|openpyxl|autofit|python-pptx|PyMuPDF/);
  }
  const result = requests[2].input.find((item) => item.type === 'function_call_output');
  const word = await readFile(new URL('../src/skills/word/SKILL.md', import.meta.url), 'utf8');
  assert.equal(result.output.trim(), word.trim());
  assert.equal(create.mock.callCount(), 0);
});

test('一次 read 可批量加载多个技能，去重、保序且不启动 FC', async (t) => {
  const create = t.mock.method(Sandbox, 'create', assert.fail);
  const sandbox = { config: sandboxConfig({ FC_SANDBOX_API_KEY: 'test' }) };
  const word = '/home/user/skills/word/SKILL.md';
  const pdf = '/home/user/skills/pdf/SKILL.md';
  const requests = await mockResponses(t, [
    toolReply('read', { path: [word, pdf, word] }, 1),
    reply('已读取'),
    toolReply('read', { path: [word, '/home/user/report.txt'] }, 2),
    reply('拒绝批量打开普通文件'),
  ]);
  await runPromptWithSession('生成 Word 和 PDF', { provider: 'openai', sandbox });
  assert.equal(requests.length, 2);
  const output = (request) => request.input.find((item) => item.type === 'function_call_output').output;
  assert.match(output(requests[1]), /python-docx[\s\S]*PyMuPDF/);
  assert.equal(output(requests[1]).match(/python-docx/g)?.length, 1);
  assert.doesNotMatch(output(requests[1]), /openpyxl|python-pptx/);
  await runPromptWithSession('读取多份文件', { provider: 'openai', sandbox });
  assert.match(output(requests[3]), /批量读取仅支持技能说明/);
  assert.equal(create.mock.callCount(), 0);
});

test('Pi 只转发成功的计划，错误参数可更正，计划不计入工具进度', async (t) => {
  const step = { step: '整理数据', status: 'in_progress' };
  const plan = [step, { step: '核对结果', status: 'pending' }];
  const requests = await mockResponses(t, [
    toolReply('update_plan', { plan: [step, step] }, 1),
    toolReply('update_plan', { plan: [{ ...step, step: '   ' }] }, 2),
    toolReply('update_plan', { plan }, 3),
    reply('已整理'),
  ]);
  const plans = [];
  const result = await runPromptWithSession('分析数据', {
    provider: 'openai',
    onPlan: (value) => plans.push(value),
    onTool: assert.fail,
  });
  assert.deepEqual(plans, [plan]);
  assert.equal(result.text, '已整理');
  assert.match(JSON.stringify(requests[1].input), /最多只能有一个/);
  const saved = result.snapshot.entries.filter((e) => e.message?.role === 'toolResult');
  assert.deepEqual(saved.at(-1).message.details, { plan });
});

test('更新计划不重置连续工具错误计数，达到上限仍停止调用', async (t) => {
  const attempts = [0, 1, 2].map((i) => toolReply('publish_file', { name: '../invalid.csv' }, i));
  attempts.splice(1, 0, toolReply('update_plan', { plan: [{ step: '生成文件', status: 'in_progress' }] }, 3));
  const requests = await mockResponses(t, [...attempts, reply('交付失败')]);
  const create = t.mock.method(Sandbox, 'create', async () => {
    throw new Error('意外创建沙箱');
  });
  const sandbox = { config: sandboxConfig({ FC_SANDBOX_API_KEY: 'test' }), publish: t.mock.fn() };
  const result = await runPromptWithSession('生成文件', { provider: 'openai', sandbox });
  assert.equal(result.text, '交付失败');
  assert.equal(requests.length, 5);
  assert.equal(requests.at(-1).tools, undefined);
  assert.ok(!requests.at(-1).input.some((item) => item.type === 'additional_tools'));
  assert.match(JSON.stringify(requests.at(-1).input), /本轮工具已停止/);
  assert.equal(create.mock.callCount(), 0);
});
