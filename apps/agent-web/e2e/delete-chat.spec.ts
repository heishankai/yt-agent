import { expect, test, type Page } from '@playwright/test';

const base = '**/yt-agent/api/sessions';
const ok = (data: unknown) => ({ json: { success: true, data } });

/**
 * 从指定聊天的更多菜单中选择删除。
 * @param page 当前浏览器页面。
 * @param title 目标聊天标题。
 * @returns 对应会话的删除确认气泡。
 */
async function openDeleteConfirm(page: Page, title: string) {
  const row = page.getByLabel('最近聊天').getByRole('listitem').filter({ hasText: title });
  await row.hover();
  await row.locator('.ant-conversations-menu-icon').click();
  await page.getByRole('menuitem', { name: '删除' }).click();
  const confirmation = page.getByRole('tooltip');
  await expect(confirmation).toContainText(title);
  await expect(confirmation).toContainText('永久删除，无法恢复');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  return confirmation;
}

test.beforeEach(async ({ page }) => {
  await page.route(base + '/chats', (route) =>
    route.fulfill(
      ok([
        { session_id: 'a', title: '采购清单' },
        { session_id: 'b', title: '配送进度' },
      ]),
    ),
  );
  await page.route(base + '/a/messages', (route) =>
    route.fulfill(ok([{ id: 'm1', role: 'user', content: '原始消息' }])),
  );
  await page.goto('/');
  await page.getByText('采购清单').click();
  await expect(page.getByText('原始消息')).toBeVisible();
});

test('取消不发请求，确认删除当前聊天后回到欢迎页', async ({ page }) => {
  let deleted = false;
  await page.route(base + '/a', (route) => {
    expect(route.request().method()).toBe('DELETE');
    deleted = true;
    return route.fulfill({ status: 204 });
  });
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id: 'b', title: '配送进度' }])));
  const confirmation = await openDeleteConfirm(page, '采购清单');
  await confirmation.getByRole('button', { name: /取\s*消/ }).click();
  await expect(confirmation).toBeHidden();
  expect(deleted).toBe(false);
  await openDeleteConfirm(page, '采购清单');
  await confirmation.getByRole('button', { name: /删\s*除/ }).click();
  await expect(page.getByText('YT Agent，我帮你')).toBeVisible();
  await expect(page.getByText('采购清单', { exact: true })).toHaveCount(0);
  expect(deleted).toBe(true);
});

test('小窗口中确认气泡完整可见，点击外部关闭且不删除或切换聊天', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 620 });
  let deleted = false;
  await page.route(base + '/b', (route) => {
    deleted = true;
    return route.fulfill({ status: 204 });
  });
  const confirmation = await openDeleteConfirm(page, '配送进度');
  await expect(confirmation).toBeInViewport({ ratio: 1 });
  await page.getByRole('textbox').click();
  await expect(confirmation).toBeHidden();
  await expect(page.locator('header h1')).toHaveText('采购清单');
  expect(deleted).toBe(false);
});

test('删除其他聊天时保留选中的会话、历史和草稿', async ({ page }) => {
  await page.route(base + '/b', (route) => route.fulfill({ status: 204 }));
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id: 'a', title: '采购清单' }])));
  const input = page.getByRole('textbox');
  await input.fill('未发送的内容');
  const confirmation = await openDeleteConfirm(page, '配送进度');
  await confirmation.getByRole('button', { name: /删\s*除/ }).click();
  await expect(page.getByText('配送进度', { exact: true })).toHaveCount(0);
  await expect(page.getByText('原始消息')).toBeVisible();
  await expect(input).toHaveValue('未发送的内容');
});

test('其他页面已删除的会话可静默移除', async ({ page }) => {
  await page.route(base + '/a', (route) => route.fulfill({ status: 204 }));
  await page.route(base + '/chats', (route) => route.fulfill(ok([])));
  const confirmation = await openDeleteConfirm(page, '采购清单');
  await confirmation.getByRole('button', { name: /删\s*除/ }).click();
  await expect(page.getByText('YT Agent，我帮你')).toBeVisible();
  await expect(page.locator('.ant-message-error')).toHaveCount(0);
});

test('删除接口返回 404 时展示后端错误并保留聊天', async ({ page }) => {
  const message = '会话不存在';
  await page.route(base + '/a', (route) => route.fulfill({ status: 404, json: { success: false, message } }));
  const confirmation = await openDeleteConfirm(page, '采购清单');
  await confirmation.getByRole('button', { name: /删\s*除/ }).click();
  await expect(page.locator('.ant-message-error')).toHaveText([message]);
  await expect(page.getByLabel('最近聊天').getByText('采购清单', { exact: true })).toBeVisible();
});

test('其他页面发起的任务仍在运行时展示后端提示，保留聊天', async ({ page }) => {
  const message = '该聊天正在排队或回复中，请稍后再删除';
  await page.route(base + '/a', (route) => route.fulfill({ status: 409, json: { success: false, message } }));
  const confirmation = await openDeleteConfirm(page, '采购清单');
  await confirmation.getByRole('button', { name: /删\s*除/ }).click();
  await expect(page.locator('.ant-message-error')).toHaveText([message]);
  await expect(page.getByText('原始消息')).toBeVisible();
  await expect(page.getByLabel('最近聊天').getByText('采购清单', { exact: true })).toBeVisible();
});

test('切到新聊天后，仍在接收回复的后台聊天禁止删除', async ({ page }) => {
  await page.route(base + '/a/runs', (route) => route.fulfill(ok({ job_id: '42' })));
  await page.route(base + '/a/runs/42/stream', (route) => route.abort());
  await page.route(base + '/a/runs/42', (route) => route.fulfill(ok({ state: 'active' })));
  const input = page.getByRole('textbox');
  await input.fill('追问');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '停止回复' })).toBeVisible();
  await page.getByText('新建聊天', { exact: true }).click();
  const row = page.getByLabel('最近聊天').getByRole('listitem').filter({ hasText: '采购清单' });
  await row.hover();
  await row.locator('.ant-conversations-menu-icon').click();
  await expect(page.getByRole('menuitem', { name: '删除' })).toBeDisabled();
});
