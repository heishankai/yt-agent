import { expect, test, type Page } from '@playwright/test';

const base = '**/yt-agent/api/sessions';
const path = base + '/s1';
const job = path + '/runs/42';
const chat = { session_id: 's1', title: '配送进度' };
const user = { id: 'm1', role: 'user', content: '什么时候到？' };
const reply = { id: 'm2', role: 'assistant', content: '预计**周五**到货。' };
const ok = (data: unknown) => ({ json: { success: true, data } });
const failed = { json: { success: false, message: '请稍后重试' } };
const stream = (body: string) => ({ contentType: 'text/event-stream', body });
const completed = stream('event: state\ndata: {"state":"completed"}\n\n');

/**
 * 从侧栏打开已有会话，等历史消息加载完成。
 * @param page 当前浏览器页面。
 */
async function openChat(page: Page) {
  await page.goto('/');
  await page.getByText(chat.title, { exact: true }).click();
  await expect(page.getByLabel('聊天记录')).toHaveAttribute('aria-busy', 'false');
}

test.beforeEach(async ({ page }) => {
  await page.route(base + '/chats', (route) => route.fulfill(ok([chat])));
  await page.route(path + '/messages', (route) => route.fulfill(ok([])));
  await page.route(path + '/runs', (route) => route.fulfill(ok({ job_id: '42' })));
  await page.route(job + '/stream', (route) => route.fulfill(completed));
});

test('首页可折叠侧栏，选择快捷操作只填写草稿', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(chat.title)).toBeVisible();
  const sidebar = page.getByRole('complementary');
  await expect(page.locator('header')).toHaveCount(0);
  await sidebar.getByRole('button', { name: '收起侧边栏', expanded: true }).click();
  await expect(page.getByText(chat.title)).toBeHidden();
  const expand = sidebar.getByRole('button', { name: '展开侧边栏', expanded: false });
  await expect(expand).toBeInViewport({ ratio: 1 });
  await expand.press('Enter');
  await expect(page.getByText(chat.title)).toBeVisible();
  await page.getByRole('button', { name: '分析数据' }).click();
  await expect(page.getByRole('textbox')).toHaveValue('帮我分析以下数据');
});

test('新聊天创建期间立即显示思考提示，创建失败后恢复草稿', async ({ page }) => {
  const pending = Promise.withResolvers<void>();
  await page.route(base, async (route) => {
    await pending.promise;
    await route.fulfill(failed);
  });
  await page.goto('/');
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  const history = page.getByLabel('聊天记录');
  await expect(history.getByText(user.content)).toBeVisible();
  await expect(history.getByRole('status')).toHaveText('正在思考…');
  pending.resolve();
  await expect(history).toHaveCount(0);
  await expect(input).toHaveValue(user.content);
});

test('首条提问创建聊天，完成后展示 Markdown，刷新后可从侧栏继续聊天', async ({ page }) => {
  const calls: unknown[] = [];
  let finished = false;
  await page.route(base + '/chats', (route) => route.fulfill(ok(calls.length ? [chat] : [])));
  await page.route(base, (route) => {
    calls.push('create');
    return route.fulfill(ok({ id: chat.session_id }));
  });
  await page.route(path + '/runs', (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill(ok({ job_id: '42' }));
  });
  await page.route(job + '/stream', (route) => {
    finished = true;
    return route.fulfill(completed);
  });
  await page.route(path + '/messages', (route) => route.fulfill(ok(finished ? [user, reply] : [])));
  await page.goto('/');
  await expect(page.getByText('暂无聊天记录')).toBeVisible();
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByLabel('最近聊天').getByText(chat.title)).toBeVisible();
  await expect(page.locator('header h1')).toHaveText(chat.title);
  const answer = page.getByLabel('聊天记录').locator('strong');
  await expect(answer).toHaveText('周五');
  await page.reload();
  await page.getByText(chat.title).click();
  await expect(answer).toHaveText('周五');
  await expect(page.getByText(user.content)).toHaveCount(1);
  expect(calls).toEqual(['create', { prompt: user.content }]);
});

test('顶栏随会话切换，收起侧栏保留标题，新聊天隐藏标题', async ({ page }) => {
  const other = { session_id: 's2', title: '各地区物流运输费用与配送时效对比报告' };
  await page.setViewportSize({ width: 600, height: 700 });
  await page.route(base + '/chats', (route) => route.fulfill(ok([chat, other])));
  await page.route(base + '/s2/messages', (route) => route.fulfill(ok([user, reply])));
  await page.goto('/');
  await expect(page.locator('header')).toHaveCount(0);
  await page.getByLabel('最近聊天').getByText(chat.title).click();
  const title = page.locator('header h1');
  await expect(title).toHaveText(chat.title);
  await page.getByLabel('最近聊天').getByText(other.title).click();
  await expect(title).toHaveText(other.title);
  await expect(title).toHaveAttribute('title', other.title);
  await expect(title).toHaveCSS('text-overflow', 'ellipsis');
  await page.getByRole('button', { name: '收起侧边栏' }).click();
  await expect(title).toBeVisible();
  await page.getByRole('button', { name: '展开侧边栏' }).click();
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(page.locator('header')).toHaveCount(0);
});

test('输入法确认和换行不提交，提交失败后保留草稿供再次发送', async ({ page }) => {
  const bodies: unknown[] = [];
  await page.route(path + '/runs', (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill(bodies.length === 1 ? failed : ok({ job_id: '42' }));
  });
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill('你好');
  await input.dispatchEvent('compositionstart');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.dispatchEvent('compositionend');
  await input.press('Shift+Enter');
  await input.pressSequentially('123');
  await expect(input).toHaveValue('你好\n123');
  expect(bodies).toHaveLength(0);
  await input.press('Enter');
  await expect(page.locator('.ant-message-error')).toHaveText(['请稍后重试']);
  await expect(input).toHaveValue('你好\n123');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(input).toHaveValue('');
  await expect.poll(() => bodies).toEqual([{ prompt: '你好\n123' }, { prompt: '你好\n123' }]);
});

test('切换已有聊天和新聊天时分别保留输入草稿', async ({ page }) => {
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill('采购数量是多少？');
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(input).toHaveValue('');
  await input.fill('预计几点送到？');
  await page.getByText(chat.title).click();
  await expect(input).toHaveValue('采购数量是多少？');
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(input).toHaveValue('预计几点送到？');
});

test('侧栏加载失败只提示一次，刷新后重新加载列表', async ({ page }) => {
  await page.route(base + '/chats', (route) => route.fulfill(failed), { times: 1 });
  await page.goto('/');
  await expect(page.locator('.ant-message-error')).toHaveText(['请稍后重试']);
  await page.reload();
  await expect(page.getByText(chat.title)).toBeVisible();
});

test('历史消息加载失败后刷新页面可重新打开会话', async ({ page }) => {
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, reply])));
  await page.route(path + '/messages', (route) => route.fulfill(failed), { times: 1 });
  await page.goto('/');
  await page.getByText(chat.title).click();
  await expect(page.locator('.ant-message-error')).toHaveText(['请稍后重试']);
  await expect(page.getByRole('main')).not.toContainText('聊天记录加载失败');
  await expect(page.getByRole('button', { name: '重新加载聊天记录' })).toHaveCount(0);
  await page.reload();
  await page.getByText(chat.title).click();
  await expect(page.getByText(user.content)).toBeVisible();
});

test('业务失败即使附带任务 ID 也拒绝提交，只提示一次并恢复草稿', async ({ page }) => {
  await page.route(path + '/runs', (route) =>
    route.fulfill({ json: { success: false, message: '当前会话暂不可用', data: { job_id: '42' } } }),
  );
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await expect(page.locator('.ant-message-error')).toHaveText(['当前会话暂不可用']);
  await expect(input).toHaveValue(user.content);
  await expect(page.getByLabel('聊天记录')).not.toContainText(user.content);
});

test('网关未返回文案时按状态码提示，断网时提示检查网络', async ({ page }) => {
  await page.route(path + '/runs', (route) => route.abort('internetdisconnected'));
  await page.route(path + '/runs', (route) => route.fulfill({ status: 502, body: 'Bad Gateway' }), { times: 1 });
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await expect(page.locator('.ant-message-error')).toHaveText(['服务连接失败，请稍后再试']);
  await expect(input).toHaveValue(user.content);
  await input.press('Enter');
  await expect(page.getByText('网络连接失败，请稍后重试')).toBeVisible();
  await expect(input).toHaveValue(user.content);
});

test('任务已清理时静默读取历史，不提示 404', async ({ page }) => {
  await openChat(page);
  await page.route(job + '/stream', (route) => route.abort());
  await page.route(job, (route) => route.fulfill({ status: 404, json: { success: false, message: '任务不存在' } }));
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, reply])));
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await expect(page.getByLabel('聊天记录').locator('strong')).toHaveText('周五');
  await expect(page.locator('.ant-message-error')).toHaveCount(0);
});

test('实时预览中断后查询原任务，完整回复只展示一次', async ({ page }) => {
  let complete = false;
  let submissions = 0;
  await page.route(path + '/runs', (route) => {
    submissions++;
    return route.fulfill(ok({ job_id: '42' }));
  });
  await page.route(path + '/messages', (route) => route.fulfill(ok(complete ? [user, reply] : [])));
  await page.route(job, (route) => route.fulfill(ok({ state: complete ? 'completed' : 'active' })));
  // 浏览器解析真实 SSE 帧，响应结束模拟网络中断。
  await page.route(job + '/stream', (route) =>
    route.fulfill(stream('event: delta\ndata: {"delta":"预计"}\n\nevent: delta\ndata: {"delta":"周五"}\n\n')),
  );
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  const answer = page.getByLabel('聊天记录').locator('.x-markdown');
  await expect(answer).toHaveText('预计周五');
  complete = true;
  await expect(answer).toHaveText('预计周五到货。');
  await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
  expect(submissions).toBe(1);
});

test('订阅前已完成时直接读取历史，不再轮询', async ({ page }) => {
  let queries = 0;
  let done = false;
  await page.route(path + '/messages', (route) => route.fulfill(ok(done ? [user, reply] : [])));
  await page.route(job, (route) => {
    queries++;
    return route.fulfill(ok({ state: 'completed' }));
  });
  await page.route(job + '/stream', (route) => {
    done = true;
    return route.fulfill(completed);
  });
  await openChat(page);
  await page.getByRole('textbox').fill(user.content);
  await page.getByRole('textbox').press('Enter');
  await expect(page.getByLabel('聊天记录').locator('.x-markdown')).toHaveText('预计周五到货。');
  expect(queries).toBe(0);
});
