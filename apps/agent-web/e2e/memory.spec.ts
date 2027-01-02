import { expect, test, type Page } from './fixtures';

const base = '**/yt-agent/api/sessions';
const ok = (data: unknown) => ({ json: { success: true, data } });
const content = '默认按月汇总成本';

async function openChat(page: Page, action = 'saved') {
  let reads = 0;
  await page.route(base + '/chats', (route) => route.fulfill(ok([{ session_id: 'a', title: '记忆测试' }])));
  await page.route(base + '/a/messages', (route) =>
    route.fulfill(
      ok([
        {
          id: 'reply',
          role: 'assistant',
          content: '好的。',
          execution: { tools: [], duration_ms: 100, status: 'completed', memory_event: { id: 'm', action } },
        },
      ]),
    ),
  );
  await page.route(base + '/memories', (route) => {
    reads++;
    return route.fulfill(ok([{ id: 'm', content }]));
  });
  await page.goto('/');
  await page.getByText('记忆测试', { exact: true }).click();
  await expect(page.getByText(action === 'saved' ? '已更新记忆' : '待删除的记忆')).toBeVisible();
  await expect(page.getByText('确认保存')).toHaveCount(0);
  expect(reads).toBe(0);
}
test('聊天只显示一行记忆提示，查看时才读内容，可以直接撤销', async ({ page }) => {
  await page.route(base + '/a/messages/reply/memory/undo', (route) => {
    expect(route.request().method()).toBe('POST');
    return route.fulfill({ status: 204 });
  });
  await openChat(page);
  await page.getByRole('button', { name: /查\s*看/ }).click();
  await expect(page.getByText(content)).toBeVisible();
  await page.getByRole('button', { name: /撤\s*销/ }).click();
  await expect(page.getByText('已更新记忆')).toHaveCount(0);
});
test('侧栏可以直接删除记忆并移除对应提示', async ({ page }) => {
  await page.route(base + '/memories/m', (route) => {
    expect(route.request().method()).toBe('DELETE');
    return route.fulfill(ok(null));
  });
  await openChat(page);
  await page.getByRole('button', { name: '个人记忆' }).click();
  await expect(page.getByRole('dialog').getByText(content)).toBeVisible();
  await page.getByRole('button', { name: '删除记忆' }).click();
  await page.getByRole('button', { name: /确\s*定/ }).click();
  await expect(page.getByText('暂无个人记忆')).toBeVisible();
  await expect(page.getByText('已更新记忆')).toHaveCount(0);
});
