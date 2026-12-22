import { expect, test, type Page } from '@playwright/test';

const base = '**/yt-agent/api/sessions';
const chat = base + '/typing';
const ok = (data: unknown) => ({ json: { success: true, data } });

/**
 * 冻结浏览器时钟，让同一批 SSE 数据中的正文和完成信号先到达，再按步推进动画。
 * @param page 当前测试页面。
 * @param answer 同时作为 SSE 正文和数据库最终回复。
 * @param reset 是否先发送一次将被重置的旧回复。
 * @returns 临时正文和历史消息的定位器。
 */
async function startReply(page: Page, answer: string, reset = false) {
  let finished = false;
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id: 'typing', title: '打字测试' }])));
  await page.route(chat + '/messages', (route) =>
    route.fulfill(ok(finished ? [{ id: 'm2', role: 'assistant', content: answer }] : [])),
  );
  await page.route(chat + '/runs', (route) => route.fulfill(ok({ job_id: '42' })));
  await page.route(chat + '/runs/42/stream', (route) => {
    finished = true;
    const old = reset ? 'event: delta\ndata: {"delta":"不应保留的预览"}\n\nevent: reset\ndata: {}\n\n' : '';
    return route.fulfill({
      contentType: 'text/event-stream',
      body:
        old +
        'event: delta\ndata: ' +
        JSON.stringify({ delta: answer }) +
        '\n\nevent: state\ndata: {"state":"completed"}\n\n',
    });
  });
  await page.goto('/');
  await expect(page.getByText('暂无消息')).toBeVisible();
  const now = new Date('2026-01-01T10:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  const input = page.getByLabel('你的问题');
  await input.fill('什么时候到？');
  await input.press('Enter');
  return {
    preview: page.getByLabel('助手回复预览'),
    history: page.getByRole('region', { name: '聊天记录' }),
  };
}

test('首字立即显示，重试清空旧缓冲，组合表情按一个字符播放', async ({ page }) => {
  const answer = '好👩🏽‍💻，周五到货。';
  const { preview, history } = await startReply(page, answer, true);
  await expect(preview).toHaveText('好');
  await page.clock.runFor(30);
  await expect(preview).toHaveText('好👩🏽‍💻');
  await page.clock.runFor(360);
  await expect(history.getByText(answer)).toHaveCount(1);
  await expect(preview).toHaveCount(0);
});

test('大段回复分批追赶，完成事件不会截断动画或造成长时间等待', async ({ page }) => {
  const answer = '周五到货。'.repeat(200);
  const { preview, history } = await startReply(page, answer);
  await expect(preview).toBeVisible();
  const first = (await preview.innerText()).length;
  expect(first).toBeLessThan(answer.length);
  await page.clock.runFor(30);
  await expect.poll(async () => (await preview.innerText()).length).toBeGreaterThan(first + 1);
  await page.clock.runFor(360);
  await expect(history.getByText(answer)).toHaveCount(1);
  await expect(preview).toHaveCount(0);
});

test('切换聊天时取消旧动画，后续文字不会进入新会话', async ({ page }) => {
  const { preview } = await startReply(page, '这条回复属于原会话');
  await expect(preview).toHaveText('这');
  await page.getByRole('button', { name: '新聊天' }).click();
  await page.clock.runFor(1000);
  await expect(preview).toHaveCount(0);
  await expect(page.getByRole('region', { name: '模型任务' })).toHaveCount(0);
});

test('开启减少动态效果时立即显示完整回复', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const answer = '直接展示完整的回复。';
  const { preview, history } = await startReply(page, answer);
  await expect(history.getByText(answer)).toHaveCount(1);
  await expect(preview).toHaveCount(0);
});
