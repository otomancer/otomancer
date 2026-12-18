import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:4173';

// The smoke test runs against the production build served by `vite preview`, so the production CSP is in force.
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: url, browserName: 'chromium', trace: 'retain-on-failure' },
  webServer: {
    command: 'pnpm exec vite preview --host 127.0.0.1',
    url,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
