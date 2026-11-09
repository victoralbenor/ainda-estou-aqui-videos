import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './test/browser', testMatch: '**/*.spec.js', workers: 1, timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:3100', headless: true },
  webServer: { command: 'node test/browser/server.js', url: 'http://127.0.0.1:3100/health/live', reuseExistingServer: false },
});
