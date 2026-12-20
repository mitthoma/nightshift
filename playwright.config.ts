import { defineConfig, devices } from '@playwright/test';

// nightshift has no website. Its product is a set of command-line scripts that
// GitHub Actions runs, so the end-to-end tests start those scripts for real,
// as separate processes, against a fake GitHub API served from the test.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
