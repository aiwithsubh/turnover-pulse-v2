import { defineConfig, devices } from '@playwright/test';

const live = process.env.BASE_URL;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e.json' }]],
  use: {
    baseURL: live ?? 'http://localhost:4173/turnover-pulse-v2/',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } }],
  webServer: live
    ? undefined
    : { command: 'npm run preview', url: 'http://localhost:4173/turnover-pulse-v2/', reuseExistingServer: !process.env.CI, timeout: 60_000 },
});
