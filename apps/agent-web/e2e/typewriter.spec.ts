import { expect, test, type Page } from './fixtures';
import type { ToolProgress } from '@yt-agent/types';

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
  const emit = (delta?: string, tools?: ToolProgress[]) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('reply', { detail })), {
      type: delta === undefined ? 'reset' : 'delta',
      data: { delta, tools },
    });
  await expect(page.locator('html')).toHaveAttribute('data-stream', 'open');
  const thinking = page.getByLabel('聊天记录').getByRole('status');
  await expect(thinking).toHaveText('正在思考…');
  await emit('好');
  await expect(preview).toHaveText('好');
  await expect(thinking).toHaveCount(0);
  return { preview, emit };
}

test('同名工具按调用更新，正文到达后保留进度，重试和结束时清除', async ({ page }) => {
  const { emit, preview } = await startReply(page);
  const status = page.getByLabel('聊天记录').getByRole('status');
  const call = { tool_call_id: 'a', label: '查询当前时间', status: 'running' } as const;
  const other = { ...call, tool_call_id: 'b' };
  await emit();
  await emit('', [call]);
  await expect(status).toHaveText('正在查询当前时间…');
  await emit('', [other, { ...call, status: 'completed' }]);
  await expect(status).toHaveText('已查询当前时间正在查询当前时间…');
  const toggle = page.getByText('工具调用（2）');
  await toggle.click();
  await page.clock.runFor(500);
  await expect(status).toBeHidden();
  await emit('北京时间');
  await page.clock.runFor(300);
  await expect(preview).toHaveText('北京时间');
  await expect(status).toBeHidden();
  await toggle.click();
  await page.clock.runFor(500);
  await emit('', [{ ...other, status: 'failed' }]);
  await expect(status).toHaveText('已查询当前时间查询当前时间失败');
  await expect(preview).toHaveText('北京时间');
  await emit();
  await expect(status).toHaveText('正在思考…');
  await emit('', [call]);
  await page.route(base + '/typing/messages', (route) =>
    route.fulfill(ok([{ id: 'answer', role: 'assistant', content: '时间已确认' }])),
  );
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('reply', { detail: { type: 'state', data: { state: 'completed' } } })),
  );
  await expect(preview).toHaveText('时间已确认');
  await expect(status).toHaveCount(0);
});

test('多次联网搜索只显示一行，更新次数并保留失败信息和其他工具', async ({ page }) => {
  const { emit } = await startReply(page);
  const history = page.getByLabel('聊天记录');
  const status = history.getByRole('status');
  const first = { tool_call_id: 'a', label: '联网搜索', status: 'completed' } as const;
  const second = { ...first, tool_call_id: 'b' };
  await emit();
  await emit('', [first, { ...second, status: 'running' }]);
  await expect(status).toHaveText('正在联网搜索…');
  await emit('', [second, first]);
  await expect(status).toHaveText('已联网搜索 2 次');
  await expect(history.getByText(/工具调用/)).toHaveCount(0);
  await expect(status.locator('.anticon-global')).toHaveCount(1);
  await expect(status.locator('.anticon-check-circle')).toHaveCount(0);
  await emit('', [{ ...first, tool_call_id: 'c', status: 'failed' }]);
  await expect(status).toHaveText('已联网搜索 3 次，其中 1 次失败');
  await emit('', [{ ...first, tool_call_id: 'time', label: '查询当前时间' }]);
  await expect(status).toContainText('已查询当前时间');
  await expect(status).toContainText('已联网搜索 3 次');
  await emit();
  await emit('', [{ ...first, status: 'failed' }]);
  await expect(status).toHaveText('联网搜索失败');
});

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

test('流式图表在围栏闭合后再绘制', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { preview, emit } = await startReply(page);
  await emit('\n\n```mermaid\nflowchart LR\n  A -->');
  await expect(preview).toContainText('flowchart LR');
  await expect(preview.locator('.diagram-root')).toHaveCount(0);
  await emit(' B\n```\n');
  await page.clock.resume();
  await expect(preview.locator('.diagram-graph svg')).toBeVisible();
});

test('流式回复跟随到底部，用户上翻后保留阅读位置', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { preview, emit } = await startReply(page);
  const history = page.getByLabel('聊天记录').locator('.ant-bubble-list-scroll-box');
  const scrollOffset = () => history.evaluate((el) => el.scrollHeight - el.clientHeight + el.scrollTop);
  const latest = page.getByRole('button', { name: '回到最新消息' });
  await emit('\n\n运输费用明细。'.repeat(50));
  await expect.poll(scrollOffset).toBeGreaterThan(0);
  await expect(latest).toBeHidden();
  await history.evaluate((el) => {
    el.scrollTop = 80 - (el.scrollHeight - el.clientHeight);
  });
  await expect(latest).toBeVisible();
  await page.clock.runFor(100);
  await emit('\n\n本月费用汇总');
  await expect(preview).toContainText('本月费用汇总');
  await expect.poll(scrollOffset).toBe(80);
  await latest.click();
  await expect(latest).toBeHidden();
});

test('执行过程实时计时，完成后收起，刷新后可查看失败、重试和每步耗时', async ({ page }) => {
  const { emit, preview } = await startReply(page);
  const history = page.getByLabel('聊天记录');
  const status = history.getByRole('status');
  const step = {
    tool_call_id: 'a',
    label: '执行代码',
    status: 'running',
    started_at: await page.evaluate(() => Date.now()),
  } as const;
  await emit();
  await emit('', [step]);
  await expect(status).toContainText('正在执行代码');
  await page.clock.runFor(2100);
  await expect(status).toContainText('2 秒');
  const failed = { ...step, status: 'failed', duration_ms: 2140 } as const;
  const retry = { tool_call_id: 'pi:retry:1', label: '重试模型请求（第 1 次）', status: 'running' } as const;
  await emit('', [failed, retry]);
  await expect(status).toContainText('执行代码失败');
  await expect(status).toContainText('正在重试模型请求');
  const execution = {
    status: 'completed',
    duration_ms: 4360,
    tools: [
      failed,
      { ...retry, status: 'completed', duration_ms: 480 },
      { tool_call_id: 'b', label: '执行代码', status: 'completed', duration_ms: 1250 },
    ],
  };
  await page.route(base + '/typing/messages', (route) =>
    route.fulfill(
      ok([
        { id: 'q', role: 'user', content: '分析订单' },
        { id: 'a', role: 'assistant', content: '处理完成', execution },
      ]),
    ),
  );
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('reply', { detail: { type: 'state', data: { state: 'completed' } } })),
  );
  await expect(preview).toHaveText('处理完成');
  const toggle = history.getByRole('button', { name: /执行完成 · 3 步 · 用时 4.4 秒.*1 步失败/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(status).toBeHidden();
  await page.reload();
  await page.getByText('打字测试', { exact: true }).click();
  await toggle.press('Enter');
  await page.clock.runFor(500);
  await expect(status).toContainText('执行代码失败');
  await expect(status).toContainText('已重试模型请求');
  await expect(status).toContainText('480 毫秒');
  await expect(status).toContainText('已执行代码');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
});

for (const state of ['cancelled', 'failed'] as const) {
  test(`无正文时在提问下保留执行记录（${state}）`, async ({ page }) => {
    const cancelled = state === 'cancelled';
    await page.route(base + '/typing/runs/42', (route) =>
      route.fulfill(ok({ state, failure_message: '云沙箱暂不可用' })),
    );
    const { emit, preview } = await startReply(page);
    await emit();
    const tool = { tool_call_id: 'fc', label: '启动云沙箱', status: 'running' } as const;
    await emit('', [tool]);
    const execution = {
      status: state,
      duration_ms: 650,
      tools: [{ ...tool, status: state, duration_ms: 500 }],
    };
    await page.route(base + '/typing/messages', (route) =>
      route.fulfill(ok([{ id: 'q', role: 'user', content: '分析订单', execution }])),
    );
    await page.evaluate(
      (state) => window.dispatchEvent(new CustomEvent('reply', { detail: { type: 'state', data: { state } } })),
      state,
    );
    await page.getByRole('button', { name: cancelled ? /已停止 · 1 步/ : /执行失败 · 1 步/ }).click();
    await page.clock.runFor(500);
    await expect(page.getByRole('status')).toContainText(cancelled ? '启动云沙箱已停止' : '启动云沙箱失败');
    if (!cancelled) await expect(page.locator('.ant-message-error')).toHaveText('云沙箱暂不可用');
    await expect(preview).toHaveCount(0);
  });
}
