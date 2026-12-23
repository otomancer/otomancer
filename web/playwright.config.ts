import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:4173';
const devBuildUrl = 'http://127.0.0.1:4174';
const pluginUrl = 'http://127.0.0.1:4175';

// The smoke test runs against the production build served by `vite preview`, so the production CSP is in force.
// The language-switching smoke tests need the pseudo-locale, which exists in development builds only: it runs against
// `vite build --mode development` (dist-dev), served the same way, so the CSP is in force there too.
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
  projects: [
    { name: 'production', testMatch: ['smoke.spec.ts', 'translations.spec.ts', 'image.spec.ts'], use: { baseURL: url } },
    { name: 'development-build', testMatch: 'smoke.spec.ts', use: { baseURL: devBuildUrl } },
    // The page of the Plugin's window, built here: it is not part of the web app's build.
    { name: 'plugin-page', testMatch: 'plugin.spec.ts', use: { baseURL: pluginUrl } },
  ],
  webServer: [
    {
      command: 'pnpm exec vite preview --host 127.0.0.1 --bypass-lock',
      url,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: 'pnpm exec vite preview --host 127.0.0.1 --port 4174 --outDir dist-dev --bypass-lock',
      url: devBuildUrl,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: 'pnpm build:plugin-ui && pnpm exec vite preview --host 127.0.0.1 --port 4175 --outDir dist-plugin --bypass-lock',
      url: `${pluginUrl}/plugin.html`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
