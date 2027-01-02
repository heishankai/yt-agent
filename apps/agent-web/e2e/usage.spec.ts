import { expect, test } from './fixtures';

const base = '**/yt-agent/api/sessions';
const ok = (data: unknown) => ({ json: { success: true, data } });
const usage = {
  model_id: 'qwen-plus',
  input_tokens: 3200,
  output_tokens: 1260,
  cache_read_tokens: 4000,
  cache_write_tokens: 0,
  total_tokens: 8460,
  context_tokens: 32000,
  context_window: 128000,
  auto_compaction: true,
};
const reply = { id: 'm1', role: 'assistant', content: '本月运费已汇总。', usage };

test.beforeEach(async ({ page }) => {
  await page.route(base + '/chats', (r) =>
    r.fulfill(
      ok([
        { session_id: 'a', title: '月度运费' },
        { session_id: 'b', title: '其他任务' },
      ]),
    ),
  );
});

test('按会话显示 Pi 窗口和整轮用量，切换模型不改写历史，不另取用量', async ({ page }) => {
  let reads = 0;
  page.on('request', (r) => {
    if (r.url().includes('/usage')) reads++;
  });
  await page.route(base + '/a/messages', (r) => r.fulfill(ok([reply])));
  await page.route(base + '/b/messages', (r) =>
    r.fulfill(ok([{ ...reply, usage: { ...usage, context_tokens: null, auto_compaction: null } }])),
  );
  await page.goto('/');
  const indicator = page.getByRole('button', { name: /上下文窗口/ });
  await expect(indicator).toHaveCount(0);
  await page.getByText('月度运费', { exact: true }).click();
  await expect(indicator).toHaveAccessibleName('上下文窗口已用 25%');
  await indicator.click();
  await expect(page.getByText('32,000 / 128,000 Token')).toBeVisible();
  await expect(page.getByText('自动压缩已开启')).toBeVisible();
  for (const text of ['8,460 Token', 'qwen-plus', '3,200', '1,260', '4,000', '0']) {
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /OpenAI/ }).click();
  await page.getByRole('menuitem', { name: /千问/ }).click();
  await expect(indicator).toHaveAccessibleName('上下文窗口已用 25%');
  await page.getByText('其他任务', { exact: true }).click();
  await expect(indicator).toHaveAccessibleName('上下文窗口暂未统计');
  await indicator.click();
  await expect(page.getByText('暂未统计')).toBeVisible();
  await expect(page.getByText('自动压缩已开启')).toHaveCount(0);
  await expect(page.getByText('32,000 / 128,000 Token')).toHaveCount(0);
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(indicator).toHaveCount(0);
  expect(reads).toBe(0);
});

test('生成中保留上一次用量，收到结束事件后同步新数据', async ({ page }) => {
  let reads = 0;
  const prompt = { id: 'm2', role: 'user', content: '按省份汇总' };
  const next = {
    ...reply,
    id: 'm3',
    content: '已完成。',
    usage: { ...usage, context_tokens: 120000, auto_compaction: false },
  };
  await page.route(base + '/a/messages', (r) =>
    r.fulfill(ok(++reads === 1 ? [reply] : [{ ...reply, usage: null }, prompt, next])),
  );
  await page.route(base + '/a/runs', (r) => r.fulfill(ok({ job_id: '42' })));
  const gate = Promise.withResolvers<void>();
  await page.route(base + '/a/runs/42/stream', async (r) => {
    await gate.promise;
    await r.fulfill({ contentType: 'text/event-stream', body: 'event: state\ndata: {"state":"completed"}\n\n' });
  });
  await page.goto('/');
  await page.getByText('月度运费', { exact: true }).click();
  const input = page.getByRole('textbox');
  await input.fill(prompt.content);
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '停止回复' })).toBeVisible();
  await expect(page.getByRole('button', { name: '上下文窗口已用 25%' })).toBeVisible();
  gate.resolve();
  await page.getByRole('button', { name: '上下文窗口已用 93.8%' }).click();
  await expect(page.getByText('自动压缩已关闭')).toBeVisible();
  expect(reads).toBe(2);
});

test('窄屏刷新后重开会话，缺少历史统计时不显示虚假占用', async ({ page }) => {
  const session = page.getByLabel('最近聊天').getByText('月度运费');
  await page.route(base + '/a/messages', (r) => r.fulfill(ok([{ ...reply, usage: undefined }])));
  await page.goto('/');
  await session.click();
  await expect(page.getByText(reply.content)).toBeVisible();
  await expect(page.getByRole('button', { name: /上下文窗口/ })).toHaveCount(0);
  await page.route(base + '/a/messages', (r) => r.fulfill(ok([reply])));
  await page.reload();
  await session.click();
  await page.getByRole('button', { name: '收起侧边栏' }).click();
  await page.setViewportSize({ width: 390, height: 640 });
  const button = page.getByRole('button', { name: '上下文窗口已用 25%' });
  await expect(page.getByRole('button', { name: '发送' })).toBeInViewport({ ratio: 1 });
  await button.press('Enter');
  await expect(page.getByText('最近一轮用量')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(page.getByText('最近一轮用量')).toBeHidden();
});
