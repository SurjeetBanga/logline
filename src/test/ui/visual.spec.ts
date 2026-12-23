import type { Page } from '@playwright/test';
import { connectionActivity, connectionLogs, withConnections } from './connections';
import { aiTab, analysis, emptySnapshot, snapshot, spanDetail, traceDetail, traces } from './data';
import { THEMES, expect, test, type Panel } from './panel';

// Screenshots of the Logs panel's key states, compared with references committed in __screenshots__/linux.
// Only Linux references are kept, because fonts and text rendering differ by platform: playwright.config.ts
// runs this project on Linux, or elsewhere when UPDATE_SNAPSHOTS is set. See "Screenshots" in CONTRIBUTING.md
// for refreshing them. Animations and the caret are off, and the data is fixed, so nothing here depends on the
// time of the run.

const shot = { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } as const;

async function compare(panel: Panel, name: string): Promise<void> {
  const { page } = panel;
  // Hover from the last click would show in the picture; move the pointer away, and let fonts load.
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot(`${name}.png`, shot);
}

const firstRow = (page: Page, table: string) => page.getByRole('table', { name: table }).getByRole('row').nth(1);

test('the Logs tab', async ({ openPanel }) => {
  await compare(await openPanel(), 'logs');
});

test('the first-run welcome', async ({ openPanel }) => {
  await compare(await openPanel({ first: emptySnapshot, firstRun: true }), 'welcome');
});

test('an event in the inspector', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('button', { name: 'GET /api/items/0 200' }).click();
  await panel.post({
    type: 'details',
    id: 20,
    target: 'main',
    text: '{"level":"error","msg":"x","service":"api"}',
    exceptions: [],
  });
  await expect(page.getByRole('complementary', { name: 'GET /api/items/0 200' })).toBeVisible();
  await compare(panel, 'inspector');
});

test('the Requests tab, with an operation chosen', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Requests' }).click();
  await panel.post(traces);
  await page
    .getByRole('table', { name: 'Operations' })
    .getByRole('button', { name: /^POST \/checkout/ })
    .click();
  await panel.post({ ...traces, operation: 'POST /checkout' });
  await expect(page.getByRole('heading', { name: 'Recent POST /checkout requests' })).toBeVisible();
  await compare(panel, 'requests');
});

test('a trace waterfall with a span open', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Requests' }).click();
  await panel.post(traces);
  await firstRow(page, 'Recent requests').click();
  await panel.post(traceDetail);
  await page.locator('#traceRows tr.trace-span[data-span-id="b"]').click();
  await panel.post(spanDetail);
  await expect(page.locator('#traceRows tr.trace-detail')).toBeVisible();
  await compare(panel, 'trace-span');
});

test('the Analyze view', async ({ openPanel }) => {
  const panel = await openPanel();
  await panel.page.getByRole('tab', { name: 'Analyze' }).click();
  await panel.post(analysis);
  await compare(panel, 'analyze');
});

test('the Connections tab, and one connection opened', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await panel.post(withConnections);
  await page.getByRole('tab', { name: 'Connections' }).click();
  await panel.post(connectionActivity);
  await compare(panel, 'connections');
  await page.getByRole('button', { name: /^prod Datadog/ }).click();
  await panel.post(connectionLogs);
  await page.waitForTimeout(400);
  await compare(panel, 'connection-opened');
});

test('the Connection form', async ({ openPanel }) => {
  const panel = await openPanel();
  await panel.openForm(1, 'add');
  await panel.page.getByRole('button', { name: 'Postgres', exact: true }).click();
  await compare(panel, 'connection-form');
});

test('the Add logs menu', async ({ openPanel }) => {
  const panel = await openPanel();
  await panel.page.getByRole('button', { name: 'Add logs', exact: true }).click();
  await expect(panel.page.getByRole('menu', { name: 'Add logs' })).toBeVisible();
  await compare(panel, 'add-logs-menu');
});

test('the Ask agent panel', async ({ openPanel }) => {
  const panel = await openPanel();
  await panel.page.locator('#shareAgent').click();
  await expect(panel.page.getByRole('dialog', { name: 'Ask an agent' })).toBeVisible();
  await compare(panel, 'ask-agent');
});

test('a share, a fix in progress, and picked rows', async ({ openPanel }) => {
  const panel = await openPanel({
    first: {
      ...snapshot,
      agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
      agentAsk: {
        sharedAt: Date.now() - 4 * 60_000,
        fixes: [
          {
            id: '1',
            message: 'GET /api/items/0 200',
            agent: 'Claude Code',
            phase: 'failing',
            files: 1,
            source: 'api',
            at: Date.now() - 5 * 60_000,
          },
        ],
      },
    },
  });
  const rows = panel.page.locator('#logs tr.event-row');
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] });
  await rows.nth(4).click({ modifiers: ['Shift'] });
  await expect(panel.page.getByRole('toolbar', { name: 'Picked rows' })).toContainText('3 selected');
  await compare(panel, 'ask-agent-sharing');
});

test('the AI tab on Fixes', async ({ openPanel }) => {
  const panel = await openPanel({ first: { ...snapshot, ...aiTab } });
  await panel.page.getByRole('tab', { name: 'AI', exact: true }).click();
  await expect(panel.page.locator('#aiSection')).toContainText('Still failing');
  await compare(panel, 'ai-tab');
});

test('the status panel', async ({ openPanel }) => {
  const findings = [
    { siteId: 's1', code: 'secret', severity: 'error', message: 'Logged a bearer token', file: 'src/a.ts', line: 3 },
    { code: 'unattributed', severity: 'warning', message: 'Output no statement accounts for', source: 'api' },
  ];
  const panel = await openPanel({ first: { ...snapshot, doctor: { revision: 1, total: 2, findings } } });
  await panel.page.getByRole('button', { name: 'Status', exact: true }).click();
  await expect(panel.page.getByRole('dialog', { name: 'Status' })).toBeVisible();
  await compare(panel, 'status');
});

test('the narrowest side bar', async ({ openPanel }) => {
  const panel = await openPanel();
  await panel.page.setViewportSize({ width: 220, height: 600 });
  await compare(panel, 'narrowest-side-bar');
});

// The Logs tab in each of VS Code's default themes.
for (const theme of THEMES) {
  test.describe(theme, () => {
    test.use({ theme });
    test('the Logs tab', async ({ openPanel }) => {
      await compare(await openPanel(), `logs-${theme}`);
    });
  });
}
