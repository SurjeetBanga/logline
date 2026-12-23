import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  agentSessions,
  agentsMessage,
  aiCallDetail,
  aiCalls,
  aiTab,
  countSummary,
  groupedSummary,
  snapshot,
  spanDetail,
  traceDetail,
  traces,
  withContrast,
} from './data';
import { connectionActivity, connectionLogs, withConnections } from './connections';
import { expect, test } from './panel';
import { answer, checkoutList, checkoutMap, SLOW } from './trace-data';

// The Logs panel's main states checked with axe, once in each of VS Code's default themes (the projects in
// playwright.config.ts), so a colour that reads in one theme but not another shows up. Serious and critical
// violations fail, colour contrast among them.

async function audit(page: Page, state: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const found = violations
    .filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .map(({ id, help, nodes }) => ({
      rule: `${id}: ${help}`,
      nodes: nodes.map(({ target, failureSummary }) => `${target.join(' ')}: ${failureSummary?.split('\n').at(-1)}`),
    }));
  expect(found, `${state}: serious or critical accessibility violations`).toEqual([]);
}

/** The first row of a table's body, under its header row. */
const firstRow = (page: Page, table: string) => page.getByRole('table', { name: table }).getByRole('row').nth(1);

test('every tab', async ({ openPanel }) => {
  const panel = await openPanel({ first: { ...snapshot, aiCalls: { calls: 2, revision: 1 } } });
  const { page } = panel;
  await audit(page, 'Logs');
  const data: Record<string, unknown> = { Requests: traces, AI: aiCalls, Analyze: withContrast };
  for (const tab of await page.getByRole('tablist', { name: 'Views' }).getByRole('tab').all()) {
    const name = (await tab.textContent())?.trim() ?? '';
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    if (data[name]) await panel.post(data[name]);
    await audit(page, name);
  }
});

test('the service map, with a line chosen', async ({ openPanel }) => {
  const panel = await openPanel({ saved: { view: 'traces', requestsMap: true, server: '' } });
  const { page } = panel;
  await expect(page.getByRole('button', { name: 'Service map' })).toHaveAttribute('aria-pressed', 'true');
  const asked = (await panel.posted()).filter(({ type }) => type === 'serviceMap').at(-1)!;
  await panel.post({ ...checkoutMap, requestId: asked.requestId });
  await audit(page, 'the service map');
  await page.getByRole('button', { name: /^api\.stripe\.com/ }).click();
  await audit(page, 'a host chosen on the map');
});

test('a trace as a flame graph, and beside another', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Requests' }).click();
  await panel.post(checkoutList);
  for (const traceId of [SLOW, 'odd']) {
    await page.locator(`#tracesRows [data-key="${traceId}"]`).click();
    await panel.post(answer({ type: 'trace', traceId }));
    await page.getByRole('button', { name: 'Flame graph' }).click();
    await panel.post(answer({ type: 'flameGraph', traceId }));
    await page.getByRole('treeitem').nth(2).click();
    await audit(page, `the flame graph of ${traceId}`);
  }
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await panel.post(answer({ type: 'compareCandidates', traceId: 'odd' }));
  // No other trace of its operation is held, so the list of the rest is open already.
  await expect(page.getByRole('button', { name: 'Another trace…' })).toHaveAttribute('aria-expanded', 'true');
  await audit(page, 'the traces to compare with');
  await page.getByRole('list', { name: 'Other traces to compare with' }).getByRole('button').first().click();
  const { a, b } = (await panel.posted()).filter(({ type }) => type === 'compareTraces').at(-1)!;
  await panel.post(answer({ type: 'compareTraces', a, b }));
  await audit(page, 'two traces compared');
});

test('the Agents view, with a bar for each day', async ({ openPanel }) => {
  const { page } = await openPanel({ agents: true, first: agentsMessage() });
  await expect(page.getByRole('group', { name: 'Usage period' })).toBeVisible();
  await audit(page, 'the Agents view');
});

test('a log event in the inspector', async ({ openPanel }) => {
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
  await audit(page, 'a log event in the inspector');
});

test('a trace in the inspector, with a span open', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Requests' }).click();
  await panel.post(traces);
  await firstRow(page, 'Recent requests').click();
  await panel.post(traceDetail);
  await expect(page.getByRole('treegrid', { name: 'Spans and logs in this trace' })).toBeVisible();
  await audit(page, 'a trace in the inspector');
  await page.locator('#traceRows tr.trace-span[data-span-id="b"]').click();
  await panel.post(spanDetail);
  await expect(page.locator('#traceRows tr.trace-detail')).toBeVisible();
  await audit(page, 'a span open in the trace');
});

test('an AI call in the inspector', async ({ openPanel }) => {
  const panel = await openPanel({ first: { ...snapshot, aiCalls: { calls: 2, revision: 1 } } });
  const { page } = panel;
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  await panel.post(aiCalls);
  await firstRow(page, 'AI calls').click();
  await panel.post(aiCallDetail);
  await expect(page.locator('#aiCallView')).toBeVisible();
  await audit(page, 'an AI call in the inspector');
});

test('the AI tab: Fixes, Sharing, and Agent sessions', async ({ openPanel }) => {
  const panel = await openPanel({ first: { ...snapshot, ...aiTab } });
  const { page } = panel;
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  const section = page.locator('#aiSection');
  await expect(section).toContainText('Still failing');
  await audit(page, 'Fixes');
  // The pointer leaves each rail row it chose, so its tooltip does not cover the row being audited.
  await page.locator('#tabRailList [data-rail-key="section:sharing"]').click();
  await page.mouse.move(0, 0);
  await expect(section).toContainText('Last read');
  await audit(page, 'Sharing');
  await page.locator('#tabRailList [data-rail-key="section:sessions"]').click();
  await page.mouse.move(0, 0);
  await panel.post(agentSessions);
  await expect(page.getByRole('table', { name: 'Agent sessions' })).toBeVisible();
  await audit(page, 'Agent sessions');
  await panel.post({ ...agentSessions, enabled: false, sessions: [] });
  await expect(section.getByRole('button', { name: 'Show agent sessions…' })).toBeVisible();
  await audit(page, 'Agent sessions off');
});

test('the Connections tab and its form', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await panel.post(withConnections);
  await page.getByRole('tab', { name: 'Connections' }).click();
  await panel.post(connectionActivity);
  const view = page.getByRole('tabpanel', { name: 'Connections' });
  await audit(page, 'Connections');
  await view.getByRole('button', { name: /^prod Datadog/ }).click();
  await panel.post(connectionLogs);
  await expect(view.getByRole('slider', { name: 'Minute to look at' })).toBeFocused();
  await page.waitForTimeout(400);
  await audit(page, 'a connection opened');
  await view.getByRole('button', { name: 'shop-prod', exact: true }).click();
  await audit(page, 'a connection that needs signing in');
  await panel.openForm(1, 'add');
  await audit(page, 'choosing a store');
  await view.getByRole('button', { name: 'Postgres', exact: true }).click();
  await audit(page, 'a store chosen');
  await view.getByRole('button', { name: 'Connect', exact: true }).click();
  await audit(page, 'Connect with fields missing');
  await panel.post({ type: 'connectionForm', session: 1, update: { type: 'close' } });
  await panel.openForm(2, 'edit');
  await audit(page, 'a connection edited');
});

test('the menus and the search suggestions', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('button', { name: 'Add logs', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Add logs' })).toBeVisible();
  await audit(page, 'the Add logs menu');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menu', { name: 'More actions' })).toBeVisible();
  await audit(page, 'the More actions menu');
  await page.keyboard.press('Escape');

  const box = page.getByRole('combobox', { name: 'Add a filter' });
  await box.click();
  await box.pressSequentially('app');
  await expect
    .poll(async () => (await panel.posted()).filter((message) => message.type === 'autocomplete').at(-1)?.input)
    .toBe('app');
  const asked = (await panel.posted()).filter((message) => message.type === 'autocomplete').at(-1)!;
  await panel.post({ type: 'autocomplete', input: 'app', serverId: asked.serverId, fields: ['appname'], values: [] });
  await expect(page.getByRole('listbox', { name: 'Filter suggestions' })).toBeVisible();
  await audit(page, 'the search suggestions');
});

test('a summary: its table, one number, and a mistake in it', async ({ openPanel }) => {
  const panel = await openPanel({ saved: { query: '| p95(durationMs) by service, method' } });
  const { page } = panel;
  const answer = async (result: unknown) => {
    const { requestId } = (await panel.posted()).filter((message) => message.type === 'aggregate').at(-1)!;
    await panel.post({ type: 'aggregate', requestId, result });
  };
  await answer(groupedSummary(9, 12));
  await expect(page.getByRole('button', { name: 'Show all' })).toBeVisible();
  await audit(page, 'a table of groups');
  const box = page.getByRole('combobox', { name: 'Add a filter' });
  await box.fill('| median(x)');
  await box.press('Enter');
  await expect(page.getByText('Unknown function')).toBeVisible();
  await audit(page, 'a mistake in a summary');
  await box.fill('| count');
  await box.press('Enter');
  await answer(countSummary);
  await expect(page.getByRole('img', { name: /^count over/ })).toBeVisible();
  await audit(page, 'one number');
});

test('the Highlights panel, highlighted rows, and the pinned strip', async ({ openPanel }) => {
  const colors = ['yellow', 'blue', 'green', 'purple', 'red', 'orange'];
  const rules = colors.map((color, index) => ({ query: `word${index}`, color }));
  const first = {
    ...snapshot,
    events: snapshot.events.map((event, index) => ({ ...event, ...(index < 6 ? { highlight: index } : {}) })),
  };
  const panel = await openPanel({
    saved: { highlights: rules, pins: [{ id: 20, time: 1000, level: 'info', message: 'GET /api/items/0 200' }] },
    first,
  });
  const { page } = panel;
  await audit(page, 'highlighted rows and a pinned strip');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.locator('#viewPanel')).toBeVisible();
  await audit(page, 'the Highlights panel');
});

test('the About dialog', async ({ openPanel }) => {
  const panel = await openPanel();
  const info = { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin arm64 25.0.0' };
  await panel.post({ ...snapshot, openAbout: info });
  await expect(panel.page.getByRole('dialog', { name: 'Logline' })).toBeVisible();
  await audit(panel.page, 'the About dialog');
});

test('Parse lines like this…, with its sample marked and a preview', async ({ openPanel }) => {
  const panel = await openPanel();
  const sample = '2026-12-20 10:01:02 WARN slow query';
  await panel.post({ type: 'parserForm', sample, serverId: 'api', source: 'api' });
  const dialog = panel.page.getByRole('dialog', { name: 'Parse lines like this' });
  await expect(dialog).toBeVisible();
  const pattern = await panel.page.locator('#parserPattern').inputValue();
  await panel.post({
    type: 'parserPreview',
    pattern,
    names: ['time', 'level', 'message'],
    groups: [
      { name: 'time', start: 0, end: 19 },
      { name: 'level', start: 20, end: 24 },
      { name: 'message', start: 25, end: 35 },
    ],
    matched: 1,
    total: 2,
    rows: [
      { text: sample, matched: true, values: { time: 1797760862000, level: 'warn', message: 'slow query' } },
      { text: 'Compiled in 2 s', matched: false, values: {} },
    ],
  });
  await expect(panel.page.locator('#parserCount')).toHaveText('Matches 1 of 2 recent lines');
  await audit(panel.page, 'Parse lines like this');
});

test('the status panel and the Issues view', async ({ openPanel }) => {
  const findings = [
    { siteId: 's1', code: 'secret', severity: 'error', message: 'Logged a bearer token', file: 'src/a.ts', line: 3 },
    { code: 'unattributed', severity: 'warning', message: 'Output no statement accounts for', source: 'api' },
  ];
  const panel = await openPanel({ first: { ...snapshot, doctor: { revision: 1, total: 2, findings } } });
  const { page } = panel;
  await page.getByRole('button', { name: 'Status', exact: true }).click();
  const status = page.getByRole('dialog', { name: 'Status' });
  await expect(status).toBeVisible();
  await audit(page, 'the status panel');
  await status.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('#doctorView')).toBeVisible();
  await audit(page, 'the Issues view');
});

test('Ask agent, a fix in progress, and picked rows', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await panel.post({
    ...snapshot,
    agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
    agentAsk: {
      sharedAt: Date.now() - 10 * 60_000,
      fixes: [
        {
          id: '1',
          message: 'TypeError: x',
          agent: 'Claude Code',
          phase: 'failing',
          files: 1,
          source: 'api',
          at: Date.now() - 5 * 60_000,
        },
      ],
    },
  });
  await page.locator('#shareAgent').click();
  await expect(page.getByRole('dialog', { name: 'Ask an agent' })).toBeVisible();
  await audit(page, 'the Ask agent panel, with an unread share and a fix banner');
  await page.keyboard.press('Escape');
  await page
    .locator('#logs tr.event-row')
    .nth(1)
    .click({ modifiers: ['ControlOrMeta'] });
  await page
    .locator('#logs tr.event-row')
    .nth(2)
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByRole('toolbar', { name: 'Picked rows' })).toBeVisible();
  // An error row's Fix shows when it has focus too.
  await page.mouse.move(0, 0);
  await page.locator('#logs tr.event-row.level-error .message-button').first().focus();
  await expect(page.getByRole('button', { name: '✦ Fix' })).toBeVisible();
  await audit(page, 'picked rows and an error row with Fix');
});
