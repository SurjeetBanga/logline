import {
  agentSessions,
  aiCallDetail,
  aiCalls,
  aiTab,
  analysis,
  emptySnapshot,
  snapshot,
  spanDetail,
  traceDetail,
  traces,
  withContrast,
  withOperations,
} from './data';
import type { Page } from '@playwright/test';
import { connectionActivity, connectionLogs, withConnections } from './connections';
import { expect, test } from './panel';

// Layout at each panel size (the projects in playwright.config.ts): the page itself must never scroll; only
// the panels inside it do. An element that escapes its scrolling panel, such as a hidden input placed
// absolutely with no positioned ancestor, makes the page taller than the panel, and focusing it scrolls the
// tabs out of view. Every control must also be in reach: inside the panel, and not cut off by a box that
// hides what overflows it.

/** The first row of a table's body, under its header row. */
const firstRow = (page: Page, table: string) => page.getByRole('table', { name: table }).getByRole('row').nth(1);

/** The Analyze view scrolls down only: at every panel width its charts and tables fit across it. */
async function fitsAcross(page: Page, step: string): Promise<void> {
  const { scrollWidth, clientWidth } = await page
    .locator('#analysisContent')
    .evaluate(({ scrollWidth, clientWidth }) => ({ scrollWidth, clientWidth }));
  expect(scrollWidth, `${step}: Analyze is ${scrollWidth}px wide in ${clientWidth}px`).toBeLessThanOrEqual(clientWidth);
}

/** The times under each Analyze chart that show stand apart, however narrow the chart. */
async function axisReadable(page: Page, step: string): Promise<void> {
  const overlaps = await page.locator('#analysisContent .chart-axis').evaluateAll((axes) =>
    axes.flatMap((axis) => {
      const labels = [...axis.children]
        .filter((label) => getComputedStyle(label).display !== 'none')
        .map((label) => ({ text: label.textContent, box: label.getBoundingClientRect() }));
      return labels
        .slice(1)
        .filter((label, index) => label.box.left < labels[index].box.right + 4)
        .map((label, index) => `${labels[index].text} and ${label.text}`);
    }),
  );
  expect(overlaps, `${step}: axis times that touch`).toEqual([]);
}

test('every tab fits the panel without scrolling the page', async ({ openPanel }) => {
  const panel = await openPanel();
  await panel.fits('Logs');
  for (const tab of await panel.page.getByRole('tablist', { name: 'Views' }).getByRole('tab').all()) {
    const label = (await tab.textContent())?.trim() ?? '';
    await tab.click();
    await panel.fits(label);
  }
});

test("the panel runs edge to edge, without VS Code's padding at its sides", async ({ openPanel }) => {
  const { page } = await openPanel();
  const edges = await page.evaluate(() => {
    const bar = document.querySelector('.view-bar')!.getBoundingClientRect();
    return { bar: [bar.left, bar.right], width: window.innerWidth };
  });
  expect(edges.bar, 'the top row spans the panel').toEqual([0, edges.width]);
  const rail = await page.getByRole('navigation', { name: 'Sources' }).boundingBox();
  expect(rail?.x, 'the Sources rail starts at the left edge').toBe(0);
});

test("the page arrows show at their full size, not squeezed by the status bar's padding", async ({ openPanel }) => {
  const { page } = await openPanel();
  for (const name of ['Newer page', 'Older page']) {
    const icon = await page.getByRole('button', { name }).locator('svg').boundingBox();
    expect(icon?.width, `the ${name} arrow`).toBe(14);
  }
});

test('the Update button fits beside the actions', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.evaluate(() => {
    const button = document.getElementById('updateButton') as HTMLButtonElement;
    button.hidden = false;
    button.textContent = 'Update';
  });
  await panel.fits('Update button');
  const button = page.getByRole('button', { name: 'Update', exact: true });
  const box = await button.boundingBox();
  const width = page.viewportSize()!.width;
  // The action bar's buttons are transparent: this one must stand out as the editor's main button, filled with
  // Dark Modern's button background, #0078d4.
  await expect(button, 'the button keeps its fill').toHaveCSS('background-color', 'rgb(0, 120, 212)');
  expect(box && box.x >= 0 && box.x + box.width <= width, `the button is in reach: ${JSON.stringify(box)}`).toBe(true);
});

test('an opened rail fits, sliding over a narrow view rather than squeezing it', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const width = page.viewportSize()!.width;
  const view = () => page.locator('.workspace-main').evaluate((main) => main.getBoundingClientRect().width);
  // The toggles are named for what they do next: Collapse while open, Expand while collapsed.
  const sources = page.getByRole('button', { name: /^(Collapse|Expand) sources$/ });
  const before = await view();
  await sources.click();
  await panel.fits('Sources rail opened');
  await sources.click();
  // A wide panel makes room for the rail; a narrow one keeps the view and lays the rail over it.
  if (width < 520) {
    await sources.click();
    expect(await view(), 'the opened Sources rail squeezes the logs').toBeGreaterThanOrEqual(width - 40);
    await sources.click();
  }
  expect(await view()).toBe(before);
  await page.getByRole('tab', { name: 'Requests' }).click();
  await panel.post(traces);
  await page.getByRole('button', { name: /^(Collapse|Expand) filters$/ }).click();
  await panel.fits('Requests filters toggled');
  if (width < 520) expect(await view(), 'the opened filters squeeze the requests').toBeGreaterThanOrEqual(width - 40);
});

test('the Connections tab fits, with one opened and while one is added, without scrolling the page', async ({
  openPanel,
}) => {
  const panel = await openPanel();
  const { page } = panel;
  await panel.post(withConnections);
  await page.getByRole('tab', { name: 'Connections' }).click();
  await panel.post(connectionActivity);
  await panel.fits('Connections');
  const view = page.getByRole('tabpanel', { name: 'Connections' });
  await view.getByRole('button', { name: /^prod Datadog/ }).click();
  await panel.post(connectionLogs);
  await expect(view.getByRole('heading', { name: 'Logs at 13:41' })).toBeVisible();
  // The opened line grows into place while the others fold away.
  const settled = () => page.waitForTimeout(400);
  await settled();
  await panel.fits('a connection opened');
  await view.getByRole('button', { name: '‹ All' }).click();

  await panel.openForm(1, 'add');
  await settled();
  await panel.fits('choosing a store');
  await panel.post({ type: 'connectionForm', session: 1, update: { type: 'close' } });
  await panel.openForm(2, 'add');
  await settled();
  await panel.fits('choosing a store a second time');
  await view.getByRole('button', { name: 'Postgres', exact: true }).click();
  await settled();
  await panel.fits('a store chosen');
  await view.getByText('More options').click();
  await view.locator('.segment', { hasText: 'Fields' }).click();
  await panel.fits('every option');
  await view.getByRole('button', { name: 'Connect', exact: true }).click();
  await panel.fits('Connect with fields missing');
  await panel.post({ type: 'connectionForm', session: 2, update: { type: 'close' } });
  await panel.openForm(3, 'edit');
  await settled();
  await panel.fits('a connection edited');
});

test('what a Datadog search found is read in full', async ({ openPanel }) => {
  const datadog = {
    id: 'dd',
    sourceId: 'remote:dd',
    label: 'Datadog prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    watching: [],
    agents: false,
    tailing: false,
    last: { sessionId: 's', kind: 'fetch', running: false, fetched: 1000, kept: 1000, total: 57253, elapsedMs: 1840 },
  };
  const panel = await openPanel({
    saved: { server: 'remote:dd', query: 'service:recon-app' },
    first: {
      ...snapshot,
      servers: [{ id: 'remote:dd', label: 'Datadog prod', status: 'stopped', activeSessions: 0, configured: true }],
      connections: [datadog],
    },
  });
  const result = panel.page.locator('#connectionResult');
  await expect(result).toHaveText(/^Fetched 1,000 of 57,253 logs/);
  const { shown, needs } = await result.evaluate((element) => ({
    shown: element.clientWidth,
    needs: element.scrollWidth,
  }));
  expect(needs, `the result needs ${needs}px and shows ${shown}px`).toBeLessThanOrEqual(shown);
  await panel.fits('Datadog connection selected');

  // A full page of fetched rows makes the table far taller than the panel. The table gives up that
  // height, not the connection's controls: they keep at least the height of the Run button.
  await panel.post({
    ...snapshot,
    servers: [{ id: 'remote:dd', label: 'Datadog prod', status: 'stopped', activeSessions: 0, configured: true }],
    connections: [datadog],
    newest: 1000,
    matched: 1000,
    events: Array.from({ length: 1000 }, (_, index) => ({ ...snapshot.events[0], id: 1000 - index })),
  });
  const bar = await panel.page.locator('#connectionBar').boundingBox();
  const run = await panel.page.getByRole('button', { name: 'Run', exact: true }).boundingBox();
  expect(bar && run && bar.height >= run.height, `the bar is ${bar?.height}px tall`).toBe(true);
  await panel.fits('Datadog connection with many rows');
});

test('a log event open in the inspector fits', async ({ openPanel }) => {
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
  await expect(
    page.getByRole('complementary', { name: 'GET /api/items/0 200' }),
    'the inspector opens for an event',
  ).toBeVisible();
  await panel.fits('an event open in the inspector');
  await page.getByRole('button', { name: 'Close details' }).click();
  await panel.fits('the event closed again');
});

test('the pinned strip with three pins fits, and its list stays in reach', async ({ openPanel }) => {
  const pins = [20, 19, 18].map((id) => ({
    id,
    time: 1000 * id,
    level: 'info',
    message: `GET /api/items/${20 - id} 200 and a message long enough to be cut off in a narrow panel`,
  }));
  const panel = await openPanel({ saved: { pins } });
  const { page } = panel;
  await expect(page.getByRole('button', { name: 'Pinned (3)' })).toBeVisible();
  await panel.fits('three pinned events');
  const strip = await page.locator('#pinStrip').boundingBox();
  const width = page.viewportSize()!.width;
  expect(
    strip && strip.x >= 0 && strip.x + strip.width <= width,
    `the strip is in reach: ${JSON.stringify(strip)}`,
  ).toBe(true);
  await page.getByRole('button', { name: 'Pinned (3)' }).click();
  await panel.fits('the pinned strip collapsed');
  await expect(page.locator('#pinList')).toBeHidden();
});

test('the Highlights panel fits with rules, an error, and a full list', async ({ openPanel }) => {
  const rules = ['level:error', 'GET', 'service:api'].map((query, index) => ({
    query,
    color: ['yellow', 'blue', 'green'][index],
  }));
  const panel = await openPanel({ saved: { highlights: rules } });
  const { page } = panel;
  await page.getByRole('button', { name: 'View', exact: true }).click();
  const popover = page.locator('#viewPanel');
  await expect(popover, 'the Highlights panel opens').toBeVisible();
  await panel.fits('the Highlights panel');
  await page.getByRole('textbox', { name: 'Search to highlight' }).fill('/(?<=a)b/');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('#highlightMessage')).toContainText('RE2');
  await panel.fits('the Highlights panel with an error');
  const box = await popover.boundingBox();
  const size = page.viewportSize()!;
  expect(
    box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height,
    `the panel is on screen: ${JSON.stringify(box)}`,
  ).toBe(true);
  for (const query of ['a1', 'a2', 'a3', 'a4', 'a5']) {
    await page.getByRole('textbox', { name: 'Search to highlight' }).fill(query);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await expect(page.locator('#highlightMessage')).toContainText('At most 8');
  await panel.fits('the Highlights panel full');
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
});

test('an event in an inspector widened by its edge fits', async ({ openPanel }) => {
  // A width saved in a wide panel, then the same state in this one.
  const panel = await openPanel({ saved: { inspectorWidth: 900 } });
  const { page } = panel;
  const size = page.viewportSize()!;
  await page.getByRole('button', { name: 'GET /api/items/0 200' }).click();
  await panel.post({ type: 'details', id: 20, target: 'main', text: '{"level":"error"}', exceptions: [] });
  await panel.fits('an inspector with a saved width');
  const handle = page.getByRole('separator', { name: 'Resize details' });
  if (await handle.isVisible()) {
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(-size.width, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await panel.fits('the inspector dragged as wide as it goes');
  }
  await page.setViewportSize({ width: Math.max(220, Math.round(size.width * 0.6)), height: size.height });
  await panel.post({ type: 'noop' });
  await panel.fits('the panel narrowed under a wide inspector');
});

test('the status panel fits', async ({ openPanel }) => {
  const panel = await openPanel({ first: { ...snapshot, doctor: { revision: 1, total: 2, findings: [] } } });
  const { page } = panel;
  await page.getByRole('button', { name: 'Status', exact: true }).click();
  const status = page.getByRole('dialog', { name: 'Status' });
  await expect(status, 'the status panel opens').toBeVisible();
  await panel.fits('the status panel');
  await page.keyboard.press('Escape');
  await expect(status).toBeHidden();
});

test('a first run welcomes in the empty table with its leading way in in view, then offers the tour', async ({
  openPanel,
}) => {
  const panel = await openPanel({ first: emptySnapshot, firstRun: true });
  const { page } = panel;
  await expect(page.getByRole('heading', { name: 'Welcome to Logline' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Not only reachable by scrolling: the way in that leads shows without it, in the shortest panel too.
  await expect(page.getByRole('button', { name: 'Run a command…' })).toBeInViewport();
  await panel.fits('the welcome');
  await panel.post(snapshot);
  await expect(page.getByRole('heading', { name: 'Welcome to Logline' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Take the tour' })).toBeVisible();
  await panel.fits('the tour offer');
});

test('an empty panel that cannot read a terminal fits, with its reason and its buttons in reach', async ({
  openPanel,
}) => {
  const panel = await openPanel({
    first: {
      ...snapshot,
      newest: 0,
      total: 0,
      retained: 0,
      matched: 0,
      pages: 1,
      events: [],
      servers: [],
      sessions: [],
      captureTerminals: true,
      captureStatus: { state: 'attention', detail: '', active: 0, failed: 0, unreadable: 1, shell: 'powershell' },
    },
  });
  const { page } = panel;
  await expect(page.getByText("Capture is on, but Logline can't read your PowerShell terminal.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run a command…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'How to fix it' })).toBeVisible();
  await panel.fits('an unreadable terminal');
});

test('Parse lines like this… fits, its fields wide enough to type in and Save inside it', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await panel.post({ type: 'parserForm', sample: '2026-12-20 10:01:02 WARN [db] slow query', serverId: 'api' });
  const dialog = page.getByRole('dialog', { name: 'Parse lines like this' });
  await expect(dialog).toBeVisible();
  await panel.fits('Parse lines like this');
  const box = (await dialog.boundingBox())!;
  for (const field of ['#parserName', '#parserSource', '#parserTimeFormat', '#parserLevels']) {
    const { width } = (await page.locator(field).boundingBox())!;
    expect(width, `${field} is wide enough to read what is typed`).toBeGreaterThanOrEqual(
      Math.min(160, box.width - 40),
    );
  }
  const save = page.locator('#parserSave');
  await save.scrollIntoViewIfNeeded();
  const button = (await save.boundingBox())!;
  expect(button.x, 'Save starts inside the dialog').toBeGreaterThanOrEqual(box.x);
  expect(button.x + button.width, 'Save ends inside the dialog').toBeLessThanOrEqual(box.x + box.width);
});

test('the Add logs menu fits', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const add = page.getByRole('button', { name: 'Add logs', exact: true });
  if (!(await add.isVisible())) await page.getByRole('button', { name: 'Expand sources' }).click();
  await add.click();
  await expect(page.getByRole('menu', { name: 'Add logs' }), 'the Add logs menu opens').toBeVisible();
  await panel.fits('the Add logs menu');
});

test('the Issues view fits', async ({ openPanel }) => {
  const findings = [
    { siteId: 's1', code: 'secret', severity: 'error', message: 'Logged a bearer token', file: 'src/a.ts', line: 3 },
    { code: 'unattributed', severity: 'warning', message: 'Output no statement accounts for', source: 'api' },
  ];
  const panel = await openPanel({ first: { ...snapshot, doctor: { revision: 1, total: 2, findings } } });
  const { page } = panel;
  await page.getByRole('button', { name: 'Status', exact: true }).click();
  await page.getByRole('dialog', { name: 'Status' }).getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('#doctorView'), 'the Issues view opens').toBeVisible();
  await panel.fits('the Issues view');
});

test('the About dialog fits', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const info = { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin arm64 25.0.0' };
  await panel.post({ ...snapshot, openAbout: info });
  const dialog = page.getByRole('dialog', { name: 'Logline' });
  await expect(dialog, 'the About dialog opens').toBeVisible();
  await expect(dialog, 'no button looks chosen when it opens').toBeFocused();
  await panel.fits('the About dialog');
  const box = (await dialog.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x >= 0 && box.x + box.width <= width, `the dialog fits across: ${JSON.stringify(box)}`).toBe(true);
  const clipped = await dialog.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(clipped, 'nothing in the dialog is wider than the dialog').toBe(false);
});

test('a trace open in the inspector fits', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Requests' }).click();
  await panel.post(traces);
  await firstRow(page, 'Recent requests').click();
  await panel.post(traceDetail);
  await expect(
    page.getByRole('complementary', { name: 'POST /checkout · f1' }),
    'the inspector opens for a trace',
  ).toBeVisible();
  await expect(page.locator('#traceView')).toBeVisible();
  await panel.fits('a trace open in the inspector');
  await page.getByRole('button', { name: 'Close details' }).click();
  await panel.fits('the trace closed again');
});

test('a populated Analyze view fits', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await panel.post(analysis);
  await expect(page.locator('#analysisContent .group-row').first(), 'the groups are drawn').toBeVisible();
  await panel.fits('a populated Analyze view');
  await fitsAcross(page, 'a populated Analyze view');
  await axisReadable(page, 'a populated Analyze view');
  // The page never grows; the view scrolls inside itself, down to the last group.
  await page.locator('#analysisContent .group-row').last().scrollIntoViewIfNeeded();
  await panel.fits('Analyze scrolled to its end');
});

test('a populated Analyze view with a Requests table fits', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const long = `GET /api/v2/organizations/${'very-long-segment/'.repeat(6)}details`;
  const operations = withOperations.analysis.operations.map((item, index) =>
    index ? item : { ...item, operation: long },
  );
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await panel.post({ ...withOperations, analysis: { ...withOperations.analysis, operations } });
  await expect(page.locator('#analysisContent .op-row').first(), 'the table is drawn').toBeVisible();
  await expect(page.locator('#analysisContent .op-trace').first()).toBeVisible();
  await panel.fits('a Requests table with a long operation');
  await fitsAcross(page, 'a Requests table with a long operation');
});

test('Analyze with series and the series form open fits, with a long search', async ({ openPanel }) => {
  const long = `message:"${'a very long search for one kind of log line '.repeat(4)}"`;
  const series = [
    { id: 'a', query: long, measure: 'count' },
    { id: 'b', query: 'path:/orders', field: 'durationMs', measure: 'p95' },
  ];
  const panel = await openPanel({ saved: { series } });
  const { page } = panel;
  await page.getByRole('tab', { name: 'Analyze' }).click();
  const asked = (await panel.posted()).filter((message) => message.type === 'analysis').at(-1)!;
  const buckets = analysis.analysis.rate.length;
  await panel.post({
    ...analysis,
    requestId: asked.requestId,
    analysis: {
      ...analysis.analysis,
      series: series.map(({ id }) => ({
        id,
        buckets: Array.from({ length: buckets }, (_, bucket) => (bucket * 13) % 17),
        anomalous: Array.from({ length: buckets }, () => false),
      })),
    },
  });
  const section = page.locator('#analysisContent [data-section="series"]');
  await expect(section.locator('.series-chart')).toHaveCount(2);
  await page.locator('#analysisContent').getByRole('button', { name: '+ Series' }).click();
  await expect(section.getByRole('combobox', { name: 'What to chart' })).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await panel.fits('series, with the form open');
  await fitsAcross(page, 'series, with the form open');
  await axisReadable(page, 'series, with the form open');
});

test('what sets errors apart fits, with a long value', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await panel.post(withContrast);
  const section = page.locator('#analysisContent [data-section="contrast"]');
  await expect(section.locator('.bar-row').first(), 'the values are drawn').toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await panel.fits('what sets errors apart');
  await fitsAcross(page, 'what sets errors apart');
});

test('Analyze zoomed into a window, with gaps listed, fits', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const { from } = analysis.analysis.range;
  await page.getByRole('tab', { name: 'Analyze' }).click();
  const gaps = {
    ...analysis,
    analysis: {
      ...analysis.analysis,
      gaps: Array.from({ length: 5 }, (_, index) => ({
        from: from + index * 200_000,
        to: from + index * 200_000 + 60_000,
        durationMs: 60_000,
      })),
    },
  };
  await panel.post(gaps);
  await page.locator('#analysisContent .gap-list button').first().click();
  const requests = (await panel.posted()).filter((message) => message.type === 'analysis');
  await panel.post({ ...gaps, requestId: requests.at(-1)!.requestId });
  await expect(page.getByRole('navigation', { name: 'Zoom' })).toBeVisible();
  await expect(page.locator('#analysisContent .gap-list')).toBeVisible();
  await panel.fits('Analyze zoomed, with gaps listed');
  await fitsAcross(page, 'Analyze zoomed, with gaps listed');
  await axisReadable(page, 'Analyze zoomed, with gaps listed');
});

test('a section expanded with Show more fits, scrolls inside itself, and stays expanded as it refreshes', async ({
  openPanel,
}) => {
  const panel = await openPanel();
  const { page } = panel;
  const answer = async (patterns: number) => {
    const requests = (await panel.posted()).filter((message) => message.type === 'analysis');
    await panel.post({
      ...analysis,
      requestId: requests.at(-1)!.requestId,
      analysis: {
        ...analysis.analysis,
        patterns: Array.from({ length: patterns }, (_, index) => ({
          ...analysis.analysis.patterns[index % 6],
          key: `pattern ${index}`,
          count: 1000 - index,
        })),
        totals: { patterns: 64, errorGroups: 2, newErrorGroups: 1 },
      },
    });
  };
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await answer(20);
  const patterns = page.locator('#analysisContent section').filter({ hasText: 'Log patterns' });
  await patterns.getByRole('button', { name: 'Show 20 more · 44 left' }).click();
  await expect(patterns.getByText('Loading…'), 'until the rows arrive').toBeVisible();
  const asked = (await panel.posted()).filter((message) => message.type === 'analysis').at(-1)!;
  expect(asked.more, 'the request asks for the next page').toEqual({ patterns: 40 });
  await answer(40);
  await expect(patterns.locator('.group-row')).toHaveCount(40);
  await expect(patterns.getByRole('button', { name: 'Show less' })).toBeVisible();
  await panel.fits('a section expanded with Show more');
  // The rows scroll inside the section, which is no taller than most of the panel.
  const rows = patterns.locator('.paged-rows');
  const { scrollHeight, clientHeight } = await rows.evaluate((box) => ({
    scrollHeight: box.scrollHeight,
    clientHeight: box.clientHeight,
  }));
  expect(clientHeight).toBeLessThanOrEqual(Math.ceil(page.viewportSize()!.height * 0.6) + 1);
  expect(scrollHeight, 'its rows scroll').toBeGreaterThan(clientHeight);
  await rows.evaluate((box) => (box.scrollTop = 200));
  // A refresh as logs arrive draws it again, as expanded and as scrolled.
  await answer(40);
  await expect(patterns.locator('.group-row')).toHaveCount(40);
  expect(await rows.evaluate((box) => box.scrollTop)).toBe(200);
  await patterns.getByRole('button', { name: 'Show less' }).click();
  await expect(patterns.locator('.group-row')).toHaveCount(20);
  await expect(patterns.getByRole('button', { name: 'Show 20 more · 44 left' })).toBeFocused();
  await panel.fits('the section back to its first page');
});

test('a trace with a span’s details open fits', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  await page.getByRole('tab', { name: 'Requests' }).click();
  await panel.post(traces);
  await firstRow(page, 'Recent requests').click();
  await panel.post(traceDetail);
  // The waterfall narrows with the inspector: it never scrolls sideways, with a span open or not.
  const overflow = () =>
    page.evaluate(() => {
      const box = document.getElementById('inspectorBody')!;
      return box.scrollWidth - box.clientWidth;
    });
  expect(await overflow(), 'the waterfall fits across the inspector').toBeLessThanOrEqual(1);
  await page.locator('#traceRows tr.trace-span[data-span-id="b"]').click();
  await panel.post(spanDetail);
  const details = page.locator('#traceRows tr.trace-detail');
  await expect(details, 'the span’s details open under its row').toBeVisible();
  await expect(details.locator('.event-field')).toHaveCount(16);
  await panel.fits('a trace with a span open');
  expect(
    await overflow(),
    'a long value wraps inside the details instead of widening the inspector',
  ).toBeLessThanOrEqual(1);
  await page.locator('#traceRows tr.trace-span[data-span-id="b"]').click();
  await expect(details).toHaveCount(0);
  await panel.fits('the span closed again');
});

test('the AI tab fits on each section, and its rail and sessions work from the keyboard', async ({ openPanel }) => {
  const panel = await openPanel({ first: { ...snapshot, ...aiTab } });
  const { page } = panel;
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  const section = page.locator('#aiSection');
  await expect(section).toContainText('Still failing');
  await panel.fits('the AI tab on Fixes');
  await page.locator('#tabRailList [data-rail-key="section:sharing"]').click();
  await expect(section).toContainText('Last read');
  await panel.fits('the AI tab on Sharing');
  // The rail's arrow keys move between the sections; Enter chooses one.
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#tabRailList [data-rail-key="section:sessions"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await panel.post(agentSessions);
  const sessions = page.getByRole('table', { name: 'Agent sessions' });
  await expect(sessions).toBeVisible();
  await panel.fits('the AI tab on Agent sessions');
  await firstRow(page, 'Agent sessions').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'Logs' }), 'a session opens its run in Logs').toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('an AI call open in the inspector fits', async ({ openPanel }) => {
  const panel = await openPanel({ first: { ...snapshot, aiCalls: { calls: 2, revision: 1 } } });
  const { page } = panel;
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  await panel.post(aiCalls);
  await panel.fits('the AI calls list with its rail');
  await firstRow(page, 'AI calls').click();
  await panel.post(aiCallDetail);
  await expect(
    page.getByRole('complementary', { name: 'chat gpt-4o' }),
    'the inspector opens for a call',
  ).toBeVisible();
  await expect(page.locator('#aiCallView')).toBeVisible();
  await panel.fits('an AI call open in the inspector');
  await page.getByRole('button', { name: 'Close details' }).click();
  await panel.fits('the call closed again');
});
