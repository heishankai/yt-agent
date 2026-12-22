import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/yt-agent/api/sessions/chats', (route) => route.fulfill({ json: { success: true, data: [] } }));
});

test('首页加载成功并显示后端连接状态', async ({ page }) => {
  await page.route('**/yt-agent/api/health', (route) =>
    route.fulfill({
      json: {
        code: 0,
        data: { status: 'ok' },
        message: '操作成功',
        success: true,
      },
    }),
  );

  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'YT Agent 工作台' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('后端已连接');
});

test('提交问题后自动查询任务并显示模型回复', async ({ page }) => {
  const job_id = 'test-prompt-1';
  const prompt = '你好';
  const reply = '你好，有什么可以帮你的吗？';
  const success = (data: unknown) => ({
    code: 0,
    data,
    message: '操作成功',
    success: true,
  });

  await page.route('**/yt-agent/api/health', (route) => route.fulfill({ json: success({ status: 'ok' }) }));

  const session = {
    id: 'f0ca4ec1-408d-4e3d-b79a-fb211bde0942',
    tenant_id: 'test-tenant',
    principal_id: 'test-user',
    title: '联调会话',
    created_at: '2026-12-13T08:00:00.000Z',
  };
  const emptySession = { ...session, id: 'test-empty-session', title: '空会话' };
  const sessionPath = `**/yt-agent/api/sessions/${session.id}`;
  const runs = `${sessionPath}/runs`;
  await page.route('**/yt-agent/api/sessions/chats', (route) =>
    route.fulfill({ json: success([session, emptySession].map((s) => ({ session_id: s.id, title: s.title }))) }),
  );
  const question = { id: 'm1', session_id: session.id, created_at: session.created_at, role: 'user', content: prompt };
  const answer = { ...question, pi_entry_id: 'assistant-node', id: 'm2', role: 'assistant', content: reply };
  const messages: (typeof question)[] = [];
  await page.route(`${sessionPath}/messages`, (route) => route.fulfill({ json: success(messages) }));
  await page.route(`**/yt-agent/api/sessions/${emptySession.id}/messages`, (route) =>
    route.fulfill({ json: success([]) }),
  );

  await page.route(runs, (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ prompt });
    messages.push(question);
    return route.fulfill({ status: 202, json: success({ job_id }) });
  });

  let queries = 0;
  await page.route(`${runs}/${job_id}`, (route) => {
    const completed = ++queries >= 2;
    if (queries === 2) messages.push(answer);
    return route.fulfill({
      json: success({
        job_id,
        state: completed ? 'completed' : 'active',
        result: completed ? reply : null,
      }),
    });
  });

  await page.goto('/');
  await expect(page.getByLabel('你的问题')).toBeVisible();
  const selectSession = page.getByRole('button', { name: /^联调会话/ });
  const history = page.getByRole('region', { name: '聊天记录' });
  await expect(selectSession).toHaveAttribute('aria-pressed', 'true');
  await expect(history.getByText('暂无消息')).toBeVisible();
  await page.getByLabel('你的问题').fill(prompt);
  await page.getByRole('button', { name: '发送给模型' }).click();
  await expect(history.getByText(prompt, { exact: true })).toBeVisible();
  await expect(history.getByText(reply, { exact: true })).toBeVisible();
  await expect(page.getByText(reply, { exact: true })).toHaveCount(1);
  await expect(history.locator('details, summary, button')).toHaveCount(0);

  await page.getByRole('button', { name: /^空会话/ }).click();
  await expect(history.getByText('暂无消息')).toBeVisible();
  await expect(history.getByRole('listitem')).toHaveCount(0);
  await selectSession.click();
  await expect(history.getByRole('listitem')).toHaveText([`你${prompt}`, `助手${reply}`]);
});

test('空工作台可直接发送第一条消息并自动创建聊天', async ({ page }) => {
  const id = 'test-new-session';
  let creates = 0;
  await page.route('**/yt-agent/api/sessions/chats', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: creates ? [{ session_id: id, title: '首次提问' }] : [],
      },
    }),
  );
  await page.route('**/yt-agent/api/sessions', (route) => {
    expect(route.request().method()).toBe('POST');
    creates++;
    return route.fulfill({ json: { success: true, data: { id } } });
  });
  await page.route(`**/sessions/${id}/runs`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ prompt: '首次提问' });
    return route.fulfill({ json: { success: true, data: { job_id: '1' } } });
  });
  await page.route(`**/sessions/${id}/runs/1`, (route) =>
    route.fulfill({ json: { success: true, data: { state: 'completed' } } }),
  );
  await page.route(`**/sessions/${id}/messages`, (route) =>
    route.fulfill({
      json: {
        success: true,
        data: [{ id: '1', role: 'user', content: '首次提问' }],
      },
    }),
  );
  await page.goto('/');
  await page.getByLabel('你的问题').fill('首次提问');
  await page.getByRole('button', { name: '发送给模型' }).click();
  await expect(page.getByRole('navigation').getByRole('button', { name: '首次提问' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('region', { name: '聊天记录' })).toContainText('首次提问');
  expect(creates).toBe(1);
});

test('输入法确认和换行保留草稿，回车发送失败后可用按钮重试', async ({ page }) => {
  const id = 'test-composer';
  const chat = { session_id: id, title: '输入测试' };
  await page.route('**/yt-agent/api/sessions/chats', (route) =>
    route.fulfill({ json: { success: true, data: [chat] } }),
  );
  await page.route(`**/sessions/${id}/messages`, (route) => route.fulfill({ json: { success: true, data: [] } }));
  const bodies: unknown[] = [];
  await page.route(`**/sessions/${id}/runs`, (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      json: bodies.length === 1 ? { success: false, message: '稍后重试' } : { success: true, data: { job_id: '23' } },
    });
  });
  await page.route(`**/sessions/${id}/runs/23`, (route) =>
    route.fulfill({ json: { success: true, data: { state: 'completed' } } }),
  );
  await page.goto('/');
  const input = page.getByLabel('你的问题');
  await input.fill('你好');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await input.press('Shift+Enter');
  await input.pressSequentially('123');
  await expect(input).toHaveValue('你好\n123');
  expect(bodies).toHaveLength(0);
  await input.press('Enter');
  await expect(page.getByText('提交失败：稍后重试')).toBeVisible();
  await page.reload();
  await expect(input).toHaveValue('你好\n123');
  await page.getByRole('button', { name: '发送给模型' }).click();
  await expect(input).toHaveValue('');
  await page.reload();
  await expect(input).toHaveValue('');
  expect(bodies).toEqual([{ prompt: '你好\n123' }, { prompt: '你好\n123' }]);
});

test('切换并刷新已有聊天和新聊天时分别恢复未发送的草稿', async ({ page }) => {
  const chats = [
    { session_id: 'chat-a', title: '采购' },
    { session_id: 'chat-b', title: '配送' },
  ];
  await page.route('**/yt-agent/api/sessions/chats', (route) =>
    route.fulfill({ json: { success: true, data: chats } }),
  );
  await page.route('**/messages', (route) => route.fulfill({ json: { success: true, data: [] } }));
  await page.goto('/');
  const input = page.getByLabel('你的问题');
  await input.fill('采购数量是多少？');
  await page.getByRole('button', { name: '配送' }).click();
  await expect(input).toHaveValue('');
  await input.fill('预计几点送到？');
  await page.getByRole('button', { name: '新聊天' }).click();
  await expect(input).toHaveValue('');
  await input.fill('另一个问题');
  await page.reload();
  await expect(input).toHaveValue('另一个问题');
  await page.getByRole('button', { name: '配送' }).click();
  await expect(input).toHaveValue('预计几点送到？');
  await page.getByRole('button', { name: '采购' }).click();
  await page.reload();
  await expect(input).toHaveValue('采购数量是多少？');
});

test('最近聊天和历史消息加载失败后能分别重试，恢复时保留草稿', async ({ page }) => {
  const chat = { session_id: 'retry-chat', title: '配送进度' };
  let listReads = 0;
  let historyReads = 0;
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/yt-agent/api/sessions')) {
      writes.push(request.url());
    }
  });
  await page.route('**/yt-agent/api/sessions/chats', (route) => {
    if (++listReads === 1) return route.abort('failed');
    return route.fulfill({ json: { success: true, data: [chat] } });
  });
  await page.route(`**/sessions/${chat.session_id}/messages`, (route) => {
    if (++historyReads === 1) return route.abort('failed');
    return route.fulfill({
      json: {
        success: true,
        data: [{ id: '1', role: 'assistant', content: '已经发车。' }],
      },
    });
  });
  await page.goto('/');
  await expect(page.getByText(/^加载最近聊天失败/)).toBeVisible();
  const input = page.getByLabel('你的问题');
  await expect(input).toHaveCount(0);
  await page.getByRole('button', { name: '重新加载最近聊天' }).click();
  await expect(page.getByText(/^加载聊天记录失败/)).toBeVisible();
  await input.fill('预计几点到？');
  await page.getByRole('button', { name: '重新加载聊天记录' }).click();
  await expect(page.getByRole('region', { name: '聊天记录' })).toContainText('已经发车。');
  await expect(input).toHaveValue('预计几点到？');
  expect([listReads, historyReads]).toEqual([2, 2]);
  expect(writes).toEqual([]);
});

test('失败后刷新仍可重试，连续点击沿用原任务并显示一条回复', async ({ page }) => {
  const chat = { session_id: 'failed-chat', title: '失败提示测试' };
  const path = `**/yt-agent/api/sessions/${chat.session_id}`;
  await page.route('**/yt-agent/api/sessions/chats', (route) =>
    route.fulfill({ json: { success: true, data: [chat] } }),
  );
  const prompt = '今天有哪些发运任务？';
  const messages: Array<{ id: string; role: string; content: string }> = [];
  let submissions = 0;
  let retries = 0;
  let state = 'failed';
  await page.route(`${path}/messages`, (route) => route.fulfill({ json: { success: true, data: messages } }));
  await page.route(`${path}/runs`, (route) => {
    submissions++;
    messages.push({ id: 'question', role: 'user', content: prompt });
    return route.fulfill({ status: 202, json: { success: true, data: { job_id: '81' } } });
  });
  const message = '模型未返回回复内容，请稍后再试。';
  await page.route(`${path}/runs/81`, (route) =>
    route.fulfill({ json: { success: true, data: { state, failure_message: message } } }),
  );
  await page.route(`${path}/runs/81/retry`, (route) => {
    expect(route.request().method()).toBe('POST');
    retries++;
    state = 'active';
    return route.fulfill({ status: 202, json: { success: true, data: { job_id: '81' } } });
  });
  await page.goto('/');
  await page.getByLabel('你的问题').fill(prompt);
  await page.getByRole('button', { name: '发送给模型' }).click();
  const job = page.getByRole('region', { name: '模型任务' });
  await expect(job.getByRole('alert')).toHaveText(message);
  await expect(job).toContainText('任务 ID：81');
  await page.reload();
  await job.getByRole('button', { name: '重试本次回复' }).dblclick();
  await expect(job).toContainText('模型正在回复');
  await page.reload();
  await expect(job).toContainText('模型正在回复');
  messages.push({ id: 'reply', role: 'assistant', content: '一项任务' });
  state = 'completed';
  await expect(page.getByRole('region', { name: '聊天记录' }).getByRole('listitem')).toHaveText([
    `你${prompt}`,
    '助手一项任务',
  ]);
  expect([submissions, retries]).toEqual([1, 1]);
});

test('等待回复时刷新会恢复任务查询，完成后再刷新只显示一份历史消息', async ({ page }) => {
  const session_id = 'refresh-chat';
  const job_id = '73';
  const path = `**/yt-agent/api/sessions/${session_id}`;
  const prompt = '请记住今天的安排';
  const answer = '记住了。';
  const messages: { id: string; role: string; content: string }[] = [];
  let submissions = 0;
  let complete = false;
  let queries = 0;

  await page.route('**/yt-agent/api/sessions/chats', (route) =>
    route.fulfill({
      json: { success: true, data: [{ session_id, title: '刷新测试' }] },
    }),
  );
  await page.route(`${path}/messages`, (route) => route.fulfill({ json: { success: true, data: messages } }));
  await page.route(`${path}/runs`, (route) => {
    submissions++;
    messages.push({ id: 'question', role: 'user', content: prompt });
    return route.fulfill({ status: 202, json: { success: true, data: { job_id } } });
  });
  await page.route(`${path}/runs/${job_id}`, (route) => {
    queries++;
    return route.fulfill({ json: { success: true, data: { job_id, state: complete ? 'completed' : 'active' } } });
  });

  await page.goto('/');
  await page.getByLabel('你的问题').fill(prompt);
  await page.getByLabel('你的问题').press('Enter');
  await expect(page.getByText('模型正在回复…')).toBeVisible();
  await page.reload();
  await expect(page.getByText('模型正在回复…')).toBeVisible();
  const history = page.getByRole('region', { name: '聊天记录' });
  await expect(history.getByText(prompt)).toHaveCount(1);
  complete = true;
  messages.push({ id: 'reply', role: 'assistant', content: answer });
  await expect(history.getByText(answer)).toBeVisible();
  const lastQuery = queries;

  await page.reload();
  await expect(history.getByRole('listitem')).toHaveText([`你${prompt}`, `助手${answer}`]);
  await expect(page.getByRole('region', { name: '模型任务' })).toHaveCount(0);
  expect(queries).toBe(lastQuery);
  expect(submissions).toBe(1);
});

test('实时显示预览，连接中断后只显示数据库中的完整回复', async ({ page }) => {
  const session_id = 'live-preview';
  const base = '**/yt-agent/api/sessions';
  const path = base + '/' + session_id;
  const job = path + '/runs/46';
  let complete = false;
  const answer = { id: 'm2', role: 'assistant', content: '预计周五到货。' };
  const ok = (data: unknown) => ({ json: { success: true, data } });
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id, title: '实时预览' }])));
  await page.route(path + '/messages', (route) => route.fulfill(ok(complete ? [answer] : [])));
  await page.route(path + '/runs', (route) => route.fulfill(ok({ job_id: '46' })));
  await page.route(job, (route) => route.fulfill(ok({ state: complete ? 'completed' : 'active' })));
  // 浏览器解析真实 SSE 帧，响应结束模拟网络中断。
  await page.route(job + '/stream', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: 'event: state\ndata: {"state":"active"}\n\nevent: delta\ndata: {"delta":"预计"}\n\nevent: delta\ndata: {"delta":"周五"}\n\n',
    }),
  );
  await page.goto('/');
  await page.getByLabel('你的问题').fill('什么时候到？');
  await page.getByLabel('你的问题').press('Enter');
  await expect(page.getByText('模型正在回复…')).toBeVisible();
  await expect(page.getByLabel('助手回复预览')).toHaveText('预计周五');
  complete = true;
  await expect(page.getByText(answer.content, { exact: true })).toHaveCount(1);
  await expect(page.getByLabel('助手回复预览')).toHaveCount(0);
});

test('订阅前已经完成时直接刷新历史，不再发起状态轮询', async ({ page }) => {
  const session_id = 'finished';
  const base = '**/yt-agent/api/sessions';
  const path = base + '/' + session_id;
  const job = path + '/runs/48';
  const ok = (data: unknown) => ({ json: { success: true, data } });
  const answer = { id: 'm2', role: 'assistant', content: '完整结果' };
  let complete = false;
  let queries = 0;
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id, title: '已结束任务' }])));
  await page.route(path + '/messages', (route) => route.fulfill(ok(complete ? [answer] : [])));
  await page.route(path + '/runs', (route) => route.fulfill(ok({ job_id: '48' })));
  await page.route(job, (route) => {
    queries++;
    return route.fulfill(ok({ state: 'completed' }));
  });
  await page.route(job + '/stream', (route) => {
    complete = true;
    return route.fulfill({ contentType: 'text/event-stream', body: 'event: state\ndata: {"state":"completed"}\n\n' });
  });
  await page.goto('/');
  await page.getByLabel('你的问题').fill('什么时候到？');
  await page.getByLabel('你的问题').press('Enter');
  await expect(page.getByText('已完成', { exact: true })).toBeVisible();
  await expect(page.getByText(answer.content, { exact: true })).toHaveCount(1);
  expect(queries).toBe(0);
});
