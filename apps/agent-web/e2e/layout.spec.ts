import { expect, test } from './fixtures';

const base = '**/yt-agent/api/sessions';

test('切换长会话时显示最新消息，重选当前会话保留阅读位置', async ({ page }) => {
  const chats = [
    { session_id: 'a', title: '采购清单' },
    { session_id: 'b', title: '配送进度' },
  ];
  await page.route(base + '/chats', (route) => route.fulfill({ json: { success: true, data: chats } }));
  for (const { session_id, title } of chats) {
    const data = Array.from({ length: 40 }, (_, i) => ({
      id: `${session_id}-${i}`,
      role: i % 2 ? 'assistant' : 'user',
      content: `${title} 消息 ${i}`,
    }));
    await page.route(`${base}/${session_id}/messages`, (route) => route.fulfill({ json: { success: true, data } }));
  }

  await page.goto('/');
  const history = page.getByLabel('聊天记录').locator('.ant-bubble-list-scroll-box');
  const sidebar = page.getByLabel('最近聊天');
  for (const { title } of [chats[0], chats[1], chats[0]]) {
    await sidebar.getByText(title).click();
    await expect(history.getByText(`${title} 消息 39`)).toBeInViewport();
    await expect(page.getByRole('navigation', { name: '提问导航' }).getByRole('button').last()).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect.poll(() => history.evaluate((el) => Math.abs(el.scrollTop))).toBeLessThan(1);
    await history.evaluate((el) => (el.scrollTop = -el.scrollHeight));
    await expect(history.getByText(`${title} 消息 0`, { exact: true })).toBeInViewport();
  }

  const [response] = await Promise.all([
    page.waitForResponse(base + '/a/messages'),
    sidebar.getByText(chats[0].title).click(),
  ]);
  await response.finished();
  await expect(history.getByText(`${chats[0].title} 消息 0`, { exact: true })).toBeInViewport();
});

test('两栏独立滚动，顶部、账户和输入框保持原位', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 600 });
  const chats = Array.from({ length: 20 }, (_, i) => ({ session_id: String(i), title: `聊天 ${i}` }));
  const messages = Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    role: i % 2 ? 'assistant' : 'user',
    content: `消息 ${i}`,
  }));
  await page.route(base + '/chats', (route) => route.fulfill({ json: { success: true, data: chats } }));
  await page.route(base + '/0/messages', (route) => route.fulfill({ json: { success: true, data: messages } }));
  await page.goto('/');
  const sidebar = page.getByLabel('最近聊天');
  const history = page.getByLabel('聊天记录').locator('.ant-bubble-list-scroll-box');
  const input = page.getByRole('textbox');
  const header = page.getByRole('button', { name: '收起侧边栏' });
  const account = page.getByRole('group', { name: '用户信息' });
  const positions = () => Promise.all([header, account, input].map((item) => item.boundingBox()));

  await expect(page.locator('html')).toHaveCSS('overscroll-behavior-y', 'none');
  await sidebar.getByText('聊天 0', { exact: true }).click();
  await expect(history.getByText('消息 49')).toBeInViewport();
  const initial = await positions();
  const bottom = await history.evaluate((el) => el.scrollTop);
  await sidebar.hover();
  await page.mouse.wheel(0, 1200);
  await expect.poll(() => sidebar.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await history.evaluate((el) => el.scrollTop)).toBe(bottom);

  const left = await sidebar.evaluate((el) => el.scrollTop);
  await history.hover();
  await page.mouse.wheel(0, -6000);
  await expect(history.getByText('消息 0', { exact: true })).toBeInViewport();
  expect(await sidebar.evaluate((el) => el.scrollTop)).toBe(left);
  expect(await positions()).toEqual(initial);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.setViewportSize({ width: 1000, height: 420 });
  await input.fill('多行草稿\n'.repeat(15));
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(history).toBeInViewport();
  await expect(account).toBeInViewport();
});

test('按提问导航、滚动高亮并回到最新消息，切换短会话清空导航', async ({ page }) => {
  const chats = [
    { session_id: 'a', title: '运输方案' },
    { session_id: 'b', title: '短会话' },
  ];
  const messages = Array.from({ length: 12 }, (_, i) => ({
    id: String(i),
    role: i % 2 ? 'assistant' : 'user',
    content: i % 2 ? '运输建议\n\n' + '分段核算费用。\n\n'.repeat(5) : `提问 ${i / 2 + 1}`,
  }));
  const ok = (data: unknown) => ({ json: { success: true, data } });
  await page.route(base + '/chats', (route) => route.fulfill(ok(chats)));
  await page.route(base + '/a/messages', (route) => route.fulfill(ok(messages)));
  await page.route(base + '/b/messages', (route) => route.fulfill(ok(messages.slice(0, 1))));
  await page.goto('/');
  const sidebar = page.getByLabel('最近聊天');
  const history = page.getByLabel('聊天记录').locator('.ant-bubble-list-scroll-box');
  const nav = page.getByRole('navigation', { name: '提问导航' });
  const latest = page.getByRole('button', { name: '回到最新消息' });
  await sidebar.getByText('运输方案').click();
  await expect(history).toHaveCSS('scrollbar-width', 'none');
  await expect(nav.getByRole('button')).toHaveCount(6);
  await expect(nav.getByRole('button', { name: '提问 6' })).toHaveAttribute('aria-current', 'true');
  await expect(latest).toBeHidden();
  await nav.hover();
  await nav.getByText('提问 2').click();
  await expect(history.getByText('提问 2')).toBeInViewport();
  await expect(nav.getByRole('button', { name: '提问 2' })).toHaveAttribute('aria-current', 'true');
  await history.hover();
  await page.mouse.wheel(0, -3000);
  await expect(nav.getByRole('button', { name: '提问 1' })).toHaveAttribute('aria-current', 'true');
  await latest.click();
  await expect(latest).toBeHidden();
  await expect(nav.getByRole('button', { name: '提问 6' })).toHaveAttribute('aria-current', 'true');
  await sidebar.getByText('短会话').click();
  await expect(history.getByText('提问 1')).toBeVisible();
  await expect(nav).toBeHidden();
});

test('长提问目录跟随当前提问，键盘也能跳转', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 560 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const messages = Array.from({ length: 60 }, (_, i) => ({
    id: String(i),
    role: i % 2 ? 'assistant' : 'user',
    content: i % 2 ? '已收到' : `问题 ${i / 2 + 1}`,
  }));
  const ok = (data: unknown) => ({ json: { success: true, data } });
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id: 'a', title: '长对话' }])));
  await page.route(base + '/a/messages', (route) => route.fulfill(ok(messages)));
  await page.goto('/');
  await page.getByLabel('最近聊天').getByText('长对话').click();

  const history = page.getByLabel('聊天记录').locator('.ant-bubble-list-scroll-box');
  const buttons = page.getByRole('navigation', { name: '提问导航' }).getByRole('button');
  await expect(buttons.last()).toHaveAttribute('aria-current', 'true');
  await expect(buttons.last()).toBeInViewport({ ratio: 1 });

  await history.press('Home');
  await expect(buttons.first()).toHaveAttribute('aria-current', 'true');
  await expect(buttons.first()).toBeInViewport({ ratio: 1 });
  await buttons.nth(12).press('Enter');
  await expect(history.getByText('问题 13', { exact: true })).toBeInViewport();
  await expect(buttons.nth(12)).toHaveAttribute('aria-current', 'true');
});
