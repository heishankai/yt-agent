import { expect, test, type Page } from './fixtures';

const base = '**/yt-agent/api/sessions';
const ok = (data: unknown) => ({ json: { success: true, data } });

/**
 * 独立控制每段到达的时机，避免浏览器把多段正文合并为一次渲染。
 * @param page 当前浏览器页面。
 * @returns 预览定位器和发送事件的方法。
 */
async function startReply(page: Page) {
  await page.addInitScript(() => {
    class TestStream extends EventTarget {
      constructor() {
        super();
        window.addEventListener('reply', this.forward);
        document.documentElement.dataset.stream = 'open';
      }
      forward = (event: Event) => {
        const { type, data } = (event as CustomEvent).detail;
        this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
      };
      close() {
        window.removeEventListener('reply', this.forward);
      }
    }
    Object.defineProperty(window, 'EventSource', { value: TestStream });
  });
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id: 'typing', title: '打字测试' }])));
  await page.route(base + '/typing/messages', (route) => route.fulfill(ok([])));
  await page.route(base + '/typing/runs', (route) => route.fulfill(ok({ job_id: '42' })));
  await page.goto('/');
  await page.getByText('打字测试', { exact: true }).click();
  await expect(page.getByLabel('聊天记录')).toHaveAttribute('aria-busy', 'false');
  const now = new Date('2026-01-01T10:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  const input = page.getByRole('textbox');
  await input.fill('什么时候到？');
  await input.press('Enter');
  const preview = page.getByLabel('聊天记录').locator('.x-markdown');
  const emit = (delta?: string) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('reply', { detail })), {
      type: delta === undefined ? 'reset' : 'delta',
      data: { delta },
    });
  await expect(page.locator('html')).toHaveAttribute('data-stream', 'open');
  const thinking = page.getByLabel('聊天记录').getByRole('status');
  await expect(thinking).toHaveText('正在思考…');
  await emit('好');
  await expect(preview).toHaveText('好');
  await expect(thinking).toHaveCount(0);
  return { preview, emit };
}

test('重试和空白片段保留思考提示，切换会话不串台，停止后移除', async ({ page }) => {
  let stops = 0;
  await page.route(base + '/typing/runs/42/cancel', (route) => {
    expect(route.request().method()).toBe('POST');
    stops++;
    return route.fulfill(ok({ state: 'active' }));
  });
  const { emit } = await startReply(page);
  const thinking = page.getByLabel('聊天记录').getByRole('status');
  await emit();
  await expect(thinking).toBeVisible();
  await emit('  \n');
  await expect(thinking).toBeVisible();
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(thinking).toHaveCount(0);
  await page.getByText('打字测试', { exact: true }).click();
  await expect(thinking).toBeVisible();
  expect(stops).toBe(0);
  await page.getByRole('button', { name: '停止回复' }).click();
  await expect.poll(() => stops).toBe(1);
  await expect(page.getByText('正在停止')).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('reply', { detail: { type: 'state', data: { state: 'cancelled' } } })),
  );
  await expect(thinking).toHaveCount(0);
  await expect(page.getByText('正在停止')).toHaveCount(0);
  await expect(page.locator('.ant-message-error')).toHaveCount(0);
});

test('停止请求失败后仍接收回复，允许再次停止', async ({ page }) => {
  const { emit, preview } = await startReply(page);
  await page.route(base + '/typing/runs/42/cancel', (route) =>
    route.fulfill({ status: 409, json: { success: false, message: '暂时无法停止' } }),
  );
  const stop = page.getByRole('button', { name: '停止回复' });
  await stop.click();
  await expect(page.locator('.ant-message-error')).toHaveText(['暂时无法停止']);
  await expect(stop).toBeEnabled();
  await emit('的');
  await page.clock.runFor(80);
  await expect(preview).toHaveText('好的');
});

test('增量回复完整显示组合表情，重置后不保留旧文字', async ({ page }) => {
  const { preview, emit } = await startReply(page);
  await emit('👩🏽‍💻，周五到货。');
  await page.clock.runFor(16);
  await expect(preview).toHaveText('好👩🏽‍💻');
  await emit();
  await expect(preview).toHaveCount(0);
  await emit('重新回复');
  await page.clock.runFor(500);
  await expect(preview).toHaveText('重新回复');
});

test('长文本分批追赶并显示全文', async ({ page }) => {
  const { preview, emit } = await startReply(page);
  const answer = '周五到货。'.repeat(200);
  await emit(answer);
  await page.clock.runFor(64);
  await expect.poll(async () => (await preview.innerText()).length).toBeGreaterThan(2);
  expect((await preview.innerText()).length).toBeLessThan(answer.length);
  await page.clock.runFor(1500);
  await expect(preview).toHaveText('好' + answer);
});

test('切换聊天后后台回复不会进入新会话', async ({ page }) => {
  const { preview, emit } = await startReply(page);
  await page.getByText('新建聊天', { exact: true }).click();
  await emit('，周五到货。');
  await expect(preview).toHaveCount(0);
  await expect(page.getByText('YT Agent，我帮你')).toBeVisible();
  await page.getByText('打字测试', { exact: true }).click();
  await expect(preview).toHaveText('好，周五到货。');
});

test('开启减少动态效果时立即显示完整回复', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { preview, emit } = await startReply(page);
  await emit('，周五到货。');
  await expect(preview).toHaveText('好，周五到货。');
});

test('流式回复跟随到底部，用户上翻后保留阅读位置', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { preview, emit } = await startReply(page);
  const history = page.getByLabel('聊天记录');
  const latest = page.getByRole('button', { name: '回到最新消息' });
  await emit('\n\n运输费用明细。'.repeat(50));
  await expect.poll(() => history.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(latest).toBeHidden();
  await history.evaluate((el) => {
    el.scrollTop = 80;
  });
  await expect(latest).toBeVisible();
  await emit('\n\n本月费用汇总');
  await expect(preview).toContainText('本月费用汇总');
  await expect(history.evaluate((el) => el.scrollTop)).resolves.toBe(80);
  await latest.click();
  await expect(latest).toBeHidden();
});
