import { test as base } from '@playwright/test';

export { expect, type Page } from '@playwright/test';

export const test = base.extend({
  page: async ({ page }, use) => {
    const data = [
      { provider: 'openai', name: 'OpenAI', model_id: 'gpt-6.3-astra', available: true },
      { provider: 'qwen', name: '千问', model_id: 'qwen-plus', available: true },
    ];
    await page.route('**/yt-agent/api/sessions/models', (route) => route.fulfill({ json: { success: true, data } }));
    await use(page);
  },
});
