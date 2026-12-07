import { defineConfig } from '@playwright/test';
import { THEMES, type ThemeName } from './src/test/ui/panel';

// The Logs panel's browser tests (src/test/ui). Run with `npm run test:layout`, after `npm run compile`
// has built media/viewer.js. A failed test keeps its trace and a screenshot in test-results/, and
// `npx playwright show-report` opens the report written to playwright-report/.

// A short panel docked under the editor, a narrow one in the side bar, and the narrowest side bar.
const SIZES = [
  { name: 'short panel', width: 2000, height: 330 },
  { name: 'side bar', width: 420, height: 300 },
  { name: 'narrowest side bar', width: 220, height: 600 },
];

// Screenshots are compared only against Linux references, since text renders differently on each platform.
// Elsewhere the visual project runs only when UPDATE_SNAPSHOTS is set, to look at the pictures.
const VISUAL = process.platform === 'linux' || Boolean(process.env.UPDATE_SNAPSHOTS);

// CI splits the projects across two runners that take about as long: PANEL_TESTS=a11y runs the accessibility checks,
// and PANEL_TESTS=other everything else, including any project added later. Unset, every project runs. Any other
// value is refused, so a misspelt group can't quietly skip the accessibility checks.
const GROUP = process.env.PANEL_TESTS;
if (GROUP && GROUP !== 'a11y' && GROUP !== 'other') {
  throw new Error(`PANEL_TESTS must be 'a11y' or 'other', not '${GROUP}'`);
}
const inGroup = ({ name }: { name: string }) => !GROUP || name.startsWith('a11y ') === (GROUP === 'a11y');

export default defineConfig({
  testDir: 'src/test/ui',
  snapshotPathTemplate: '{testDir}/__screenshots__/{platform}/{arg}{ext}',
  fullyParallel: true,
  // A worker per core in CI: the default of half the cores runs two on GitHub's four-core Linux runner, doubling the run.
  workers: process.env.CI ? '100%' : undefined,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Every layout check runs at each size.
    ...SIZES.map(({ name, width, height }) => ({
      name,
      testMatch: /layout\.spec\.ts/,
      use: { viewport: { width, height } },
    })),
    // The side-bar overview sets its own widths.
    { name: 'overview', testMatch: /overview\.spec\.ts/, use: { viewport: { width: 420, height: 700 } } },
    // Behaviour tests choose their own sizes, starting from a wide editor panel.
    { name: 'behaviour', testMatch: /(behaviour|analysis)\.spec\.ts/, use: { viewport: { width: 1400, height: 600 } } },
    // Accessibility checks run in each of VS Code's default themes, in a wide editor panel.
    ...THEMES.map((theme) => ({
      name: `a11y ${theme}`,
      testMatch: /a11y\.spec\.ts/,
      use: { theme: theme satisfies ThemeName, viewport: { width: 1400, height: 600 } },
    })),
    // Screenshots of the key states, compared with src/test/ui/__screenshots__/linux.
    ...(VISUAL
      ? [
          {
            name: 'visual',
            testMatch: /visual\.spec\.ts/,
            retries: 0, // a retry would find the reference a first run wrote, and pass
            // Times show in the browser's zone and language, so fix them.
            use: { viewport: { width: 1400, height: 600 }, timezoneId: 'UTC', locale: 'en-US' },
          },
        ]
      : []),
  ].filter(inGroup),
});
