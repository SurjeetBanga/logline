import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// The Logs panel inside a real VS Code (src/test/e2e). Run with `npm run test:e2e`, which compiles the extension
// first. Each test starts its own VS Code, one at a time. A failed test keeps its trace and a screenshot in
// test-results/e2e/, and `npx playwright show-report playwright-report/e2e` opens the report.

const root = join(__dirname, '..', '..', '..');

export default defineConfig({
  testDir: '.',
  testMatch: /\.spec\.ts$/,
  globalSetup: join(__dirname, 'global-setup.ts'),
  outputDir: join(root, 'test-results', 'e2e'),
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // Starting VS Code is most of a test's time.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    process.env.CI ? ['github'] : ['list'],
    ['html', { open: 'never', outputFolder: join(root, 'playwright-report', 'e2e') }],
  ],
});
