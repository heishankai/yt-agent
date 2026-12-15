import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:8410';

export default defineConfig({
  testDir: './e2e',
  use: {
    baseURL,
    channel: 'chrome',
  },
  webServer: {
    command: 'pnpm run build && pnpm exec max preview --port 8410',
    url: baseURL,
    timeout: 120_000,
  },
});
