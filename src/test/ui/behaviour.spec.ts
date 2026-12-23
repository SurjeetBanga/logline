import { connectionActivity, connectionLogs, withConnections } from './connections';
import { analysis, emptySnapshot, snapshot, spanDetail, traceDetail, traces } from './data';
import { expect, test, type Panel } from './panel';

// What the Logs panel does with real pointer, keyboard, and focus, which the unit tests' fake DOM only
// stands in for. Each test sets the panel size it needs.

const row = (panel: Panel, id: number) => panel.page.locator(`#logs tr.event-row[data-id="${id}"]`);
/** The message of event `id` in the snapshot, which names its button and the inspector it opens. */
const message = (id: number) => `GET /api/items/${20 - id} 200`;
const messageButton = (panel: Panel, id: number) => row(panel, id).getByRole('button', { name: message(id) });
const inspector = (panel: Panel, id: number) => panel.page.getByRole('complementary', { name: message(id) });

/** Opens event `id` by clicking its message, as the host answers with its details. */
async function openEvent(panel: Panel, id: number): Promise<void> {
  await messageButton(panel, id).click();
  await panel.post({ type: 'details', id, target: 'main', text: '{"level":"info","msg":"x"}', exceptions: [] });
  await expect(inspector(panel, id)).toBeVisible();
}

test.describe('the inspector', () => {
  test('Up and Down on a message move between events, and Escape closes it and returns focus to the row', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    // The rows in the order they are shown, top to bottom.
    const ids = (
      await page
        .locator('#logs tr.event-row')
        .evaluateAll((rows) => rows.map((r) => Number((r as HTMLElement).dataset.id)))
    ).slice(0, 3);
    const [above, middle, below] = ids;
    await openEvent(panel, middle);
    await expect(row(panel, middle)).toHaveClass(/\bselected\b/);

    await page.keyboard.press('ArrowDown');
    await expect(row(panel, below), 'Down opens the event below').toHaveClass(/\bselected\b/);
    await expect(messageButton(panel, below)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(row(panel, above), 'Up opens the event above').toHaveClass(/\bselected\b/);
    await expect(row(panel, middle)).not.toHaveClass(/\bselected\b/);

    await expect(inspector(panel, above)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(inspector(panel, above)).toBeHidden();
    await expect(row(panel, above)).not.toHaveClass(/\bselected\b/);
    await expect(messageButton(panel, above), 'focus goes back to the row').toBeFocused();
  });

  test('sits beside the list in a wide panel and below it under 900 pixels', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await openEvent(panel, 20);
    const boxes = async () => ({
      table: (await page.locator('#eventsTable').boundingBox())!,
      inspector: (await inspector(panel, 20).boundingBox())!,
    });
    let { table, inspector: box } = await boxes();
    expect(box.x, 'beside the list').toBeGreaterThanOrEqual(table.x + table.width - 1);
    const handle = page.getByRole('separator', { name: 'Resize details' });
    await expect(handle).toBeVisible();

    await page.setViewportSize({ width: 899, height: 600 });
    // The table fits its columns to the new width once the resize is observed, a frame later.
    await expect(async () => {
      ({ table, inspector: box } = await boxes());
      expect(box.width, 'as wide as the list').toBeGreaterThan(table.width - 40);
    }).toPass();
    expect(box.y, 'below the list').toBeGreaterThanOrEqual(table.y);
    await expect(handle, 'no edge to drag below the list').toBeHidden();
  });

  test('its left edge widens it when dragged, and a double click puts it back', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await openEvent(panel, 20);
    const details = inspector(panel, 20);
    const resizer = page.getByRole('separator', { name: 'Resize details' });
    const initial = (await details.boundingBox())!.width;
    const handle = (await resizer.boundingBox())!;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(handle.x + handle.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(handle.x - 200, y, { steps: 5 });
    await page.mouse.up();
    const widened = (await details.boundingBox())!.width;
    expect(widened, 'dragging the edge left widens it').toBeGreaterThan(initial + 150);

    await resizer.dblclick();
    await expect.poll(async () => Math.round((await details.boundingBox())!.width)).toBe(Math.round(initial));
  });
});

test.describe('a row', () => {
  test('opens from a click anywhere in it, not only its message', async ({ openPanel }) => {
    const panel = await openPanel();
    await row(panel, 18)
      .getByRole('cell', { name: /^Time:/ })
      .click();
    await expect(inspector(panel, 18)).toBeVisible();
    await expect(row(panel, 18)).toHaveClass(/\bselected\b/);
  });

  test('does not open when text in it is selected with a drag', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    const cell = (await row(panel, 18)
      .getByRole('cell', { name: /^Time:/ })
      .boundingBox())!;
    const y = cell.y + cell.height / 2;
    await page.mouse.move(cell.x + 4, y);
    await page.mouse.down();
    await page.mouse.move(cell.x + cell.width - 4, y, { steps: 5 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.getSelection()?.toString().length ?? 0)).toBeGreaterThan(0);
    await expect(page.locator('#inspector')).toBeHidden();
    await expect(row(panel, 18)).not.toHaveClass(/\bselected\b/);
  });
});

test.describe('columns in a narrowing panel', () => {
  test('Source gives way first, then field columns, then Level, and Message keeps its room', async ({ openPanel }) => {
    const panel = await openPanel({ first: { ...snapshot, columns: ['service'] } });
    const { page } = panel;
    const collapsed = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLTableColElement>('#eventColumns col')]
          .filter((col) => col.style.visibility === 'collapse')
          .map((col) => col.dataset.column!),
      );
    expect(await collapsed(), 'nothing gives way in a wide panel').toEqual([]);

    // The first width, from wide to narrow, at which each column gives way.
    const gaveWay: Record<string, number> = {};
    for (let width = 1400; width >= 220; width -= 20) {
      await page.setViewportSize({ width, height: 600 });
      await panel.post({ type: 'noop' });
      for (const key of await collapsed()) gaveWay[key] ??= width;
    }
    expect(Object.keys(gaveWay).sort()).toEqual(['base:level', 'base:source', 'field:service']);
    expect(gaveWay['base:source'], 'Source before the field').toBeGreaterThanOrEqual(gaveWay['field:service']);
    expect(gaveWay['field:service'], 'the field before Level').toBeGreaterThanOrEqual(gaveWay['base:level']);

    const { message, table } = await page.evaluate(() => ({
      message: document.querySelector('#logs td[data-column="base:message"]')?.getBoundingClientRect().width ?? 0,
      table: document.getElementById('eventsTable')!.getBoundingClientRect().width,
    }));
    expect(message, `at 220px the Message column is ${message}px of a ${table}px table`).toBeGreaterThanOrEqual(
      table / 2,
    );
  });
});

test.describe('the Connections tab', () => {
  test.describe('in the short, wide panel at the bottom of the window', () => {
    test.use({ viewport: { width: 1220, height: 370 } });

    test('every store is in view, and so is all of its form', async ({ page, openPanel }) => {
      const panel = await openPanel({ first: withConnections });
      await panel.openForm(1, 'add');
      const stores = page.locator('.conn-stores button');
      const names = await stores.allTextContents();
      expect(names.length).toBeGreaterThan(10);
      for (const [index, name] of names.entries()) {
        if (index) await panel.openForm(index + 1, 'add');
        const store = page.getByRole('button', { name, exact: true });
        await expect(store).toBeInViewport({ ratio: 1 });
        await store.click();
        await expect(page.getByRole('heading', { name, exact: true })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole('button', { name: 'Connect', exact: true }), name).toBeInViewport({ ratio: 1 });
      }
    });

    test('an opened connection shows logs under its line', async ({ page, openPanel }) => {
      const panel = await openPanel({ first: withConnections });
      await page.getByRole('tab', { name: 'Connections' }).click();
      await panel.post(connectionActivity);
      await page.locator('.conn-hit').nth(1).click();
      await panel.post(connectionLogs);
      await expect(page.locator('.conn-logs li').nth(2)).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('switch')).toBeInViewport({ ratio: 1 });
    });
  });

  test('the offer of the tour waits on the Logs tab, and leaves Connect in reach', async ({ page, openPanel }) => {
    await page.setViewportSize({ width: 1080, height: 260 });
    const panel = await openPanel({ first: emptySnapshot, firstRun: true });
    await panel.post(withConnections);
    const offer = page.getByText('Your first logs are here.');
    await expect(offer).toBeVisible();
    await page.getByRole('tab', { name: 'Connections' }).click();
    await expect(offer).toBeHidden();
    await panel.openForm(1, 'add');
    await page.getByRole('button', { name: 'Azure Monitor', exact: true }).click();
    // A trial click fails when something else would take it.
    await page.getByRole('button', { name: 'Connect', exact: true }).click({ trial: true, timeout: 5_000 });
    await page.getByRole('tab', { name: 'Logs', exact: true }).click();
    await expect(offer).toBeVisible();
  });

  test('a click that leaves a field lands, though the field shows its error', async ({ page, openPanel }) => {
    const panel = await openPanel({ first: withConnections });
    await page.getByRole('tab', { name: 'Connections' }).click();
    await panel.openForm(1, 'add');
    await page.getByRole('button', { name: 'Splunk', exact: true }).click();
    const address = page.getByRole('textbox', { name: 'Address', exact: true });
    const error = page.locator('#error-url');
    const more = page.locator('.conn-more');

    // Nothing typed yet: leaving the field is no mistake.
    await address.focus();
    await more.locator('summary').click();
    await expect(more).toHaveJSProperty('open', true);
    await expect(error).toBeHidden();

    await address.fill('x');
    await address.fill('');
    await more.locator('summary').click();
    await expect(more).toHaveJSProperty('open', false);
    await expect(error).toBeVisible();
  });

  test('a connection opens with the keyboard, its marker moves with the arrows, and Escape goes back', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    await panel.post(withConnections);
    await page.getByRole('tab', { name: 'Connections' }).click();
    await panel.post(connectionActivity);
    const view = page.getByRole('tabpanel', { name: 'Connections' });
    const prod = view.getByRole('button', { name: /^prod Datadog/ });
    await prod.focus();
    await page.keyboard.press('Enter');
    const marker = view.getByRole('slider', { name: 'Minute to look at' });
    await expect(marker, 'it starts at the worst minute').toHaveValue('35');
    await expect(marker).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(view.getByRole('heading', { name: 'Logs at 13:42' })).toBeVisible();
    await expect(view.getByRole('button', { name: /^staging Loki/ }), 'the others are folded away').toBeHidden();
    await page.keyboard.press('Escape');
    await expect(prod).toBeFocused();
    // Pointing at a line reads every line at that minute.
    const box = (await view.locator('.conn-chart').nth(1).boundingBox())!;
    await page.mouse.move(box.x + (box.width * 35) / 59, box.y + box.height / 2);
    await expect(view.locator('.conn-row').nth(1)).toContainText('90 errors');
    await expect(view.locator('.conn-row').nth(0)).toContainText('30 errors');
  });

  test('a store is found by typing, and what was typed in its form is not lost to Escape', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await panel.openForm(1, 'add');
    const view = page.getByRole('tabpanel', { name: 'Connections' });
    const find = view.getByRole('textbox', { name: 'Find a store, or paste its address' });
    await expect(find).toBeFocused();
    await find.fill('postgres://dev@db.local/orders');
    await page.keyboard.press('Enter');
    await expect(view.getByRole('textbox', { name: 'Password' }), 'the one field left to fill in').toBeFocused();
    await page.keyboard.type('pw');
    await page.keyboard.press('Escape');
    await expect(view.locator('#field-url-entry')).toHaveValue('postgres://dev@db.local/orders');
    await page.keyboard.press('Enter');
    await expect(view.getByRole('button', { name: 'Connecting…' })).toBeDisabled();
    await panel.post({
      type: 'connectionForm',
      session: 1,
      update: { type: 'tested', ok: false, error: 'The server refused the password' },
    });
    await expect(view.getByRole('status')).toHaveText('The server refused the password');
    await expect(view.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});

test.describe('menus', () => {
  test('Add logs offers every way in, and leaves out Receive OpenTelemetry while the receiver runs', async ({
    openPanel,
  }) => {
    // Each item is its label and a one-line description, in two groups.
    const items = [
      'Run a command…',
      'Manage servers…',
      'Follow a log file…',
      'Follow a system log…',
      'Follow a Docker container…',
      'Follow Kubernetes pods…',
      'Open a browser…',
      'Receive OpenTelemetry',
      'Import logs…',
      'Log service…',
      'CI system…',
      'Query a database…',
    ].map((label) => new RegExp(`^\\s*${label}`));
    const panel = await openPanel();
    const { page } = panel;
    const menu = page.getByRole('menu', { name: 'Add logs' });
    const add = page.getByRole('button', { name: 'Add logs', exact: true });
    await add.click();
    await expect(menu.getByRole('menuitem')).toHaveText(items);
    await expect(menu.locator('.menu-group-label')).toHaveText(['On this machine', 'Remote']);

    await page.keyboard.press('Escape');
    await panel.post({
      ...snapshot,
      otlp: { running: true, endpoint: 'http://localhost:4318' },
      status: 'OpenTelemetry receiver on localhost:4318',
    });
    await add.click();
    await expect(menu.getByRole('menuitem').filter({ visible: true })).toHaveText(
      items.filter((_, index) => index !== 7),
    );
  });

  test('More actions offers Copy filtered results only while a filter is active', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    const menu = page.getByRole('menu', { name: 'More actions' });
    const more = page.getByRole('button', { name: 'More actions' });
    const copy = menu.getByRole('menuitem', { name: 'Copy filtered results' });
    await more.click();
    await expect(menu).toBeVisible();
    // A hidden item has no role to be found by, so its id says it is there and hidden.
    await expect(menu.locator('#copyResults')).toBeHidden();
    await expect(menu.locator('.menu-group-label')).toHaveText(['Logs', 'Show', 'Logline']);
    await expect(menu.locator('#breakOnLogs + #clear'), 'Clear logs ends the Logs group').toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more, 'Escape returns focus to the button').toBeFocused();
    const compare = page.getByRole('tab', { name: 'Compare' });
    await expect(compare, 'no production run to compare with yet').toBeHidden();
    // Show opens a tab that has no data yet, with its empty state; the arrow keys reach it.
    await page.keyboard.press('ArrowDown');
    for (const name of ['Export logs…', 'Break on matching logs', 'Clear logs', 'Metrics', 'Issues', 'Compare']) {
      await expect(menu.getByRole('menuitem', { name, exact: true })).toBeFocused();
      if (name !== 'Compare') await page.keyboard.press('ArrowDown');
    }
    await page.keyboard.press('Enter');
    await expect(compare).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#compareEmpty')).toContainText('Fetch a run from a connection');
    await expect(page.getByRole('button', { name: 'Import logs…' })).toBeVisible();
    await page.getByRole('tab', { name: 'Logs' }).click();

    const search = page.getByRole('combobox', { name: 'Add a filter' });
    await search.fill('level:error');
    await search.press('Enter');
    await more.click();
    await expect(copy).toBeVisible();
  });
});

test.describe('the trace waterfall', () => {
  async function openWaterfall(panel: Panel) {
    await panel.page.getByRole('tab', { name: 'Requests' }).click();
    await panel.post(traces);
    // The first row of the list, under its header.
    await panel.page.getByRole('table', { name: 'Recent requests' }).getByRole('row').nth(1).click();
    await panel.post(traceDetail);
    await expect(panel.page.locator('#traceRows tr.trace-span')).toHaveCount(6);
  }
  const spanRow = (panel: Panel, id: string) => panel.page.locator(`#traceRows tr.trace-span[data-span-id="${id}"]`);

  test('span rows take the arrow keys, and Enter opens a span’s details and closes them with focus kept on the row', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    await openWaterfall(panel);
    await spanRow(panel, 'a').focus();
    await expect(spanRow(panel, 'a')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(spanRow(panel, 'b'), 'Down moves to the next span').toBeFocused();
    await expect(spanRow(panel, 'b')).toHaveAttribute('tabindex', '0');
    await expect(spanRow(panel, 'a')).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('End');
    await expect(spanRow(panel, 'f')).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await expect(spanRow(panel, 'b')).toBeFocused();

    await page.keyboard.press('Enter');
    await panel.post(spanDetail);
    await expect(spanRow(panel, 'b')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#traceRows tr.trace-detail'), 'the details open under the row').toBeVisible();
    await expect(spanRow(panel, 'b'), 'focus stays on the row').toBeFocused();
    expect((await panel.posted()).filter((message) => message.type === 'span')).toEqual([
      { type: 'span', traceId: 'f1', spanId: 'b' },
    ]);

    await page.keyboard.press('Enter');
    await expect(page.locator('#traceRows tr.trace-detail')).toHaveCount(0);
    await expect(spanRow(panel, 'b')).toHaveAttribute('aria-expanded', 'false');
    await expect(spanRow(panel, 'b'), 'closing keeps focus on the row').toBeFocused();
  });
});

test.describe('the Service list', () => {
  test('narrows as you type, takes the arrow keys and Enter or a click, and is not cut off', async ({ openPanel }) => {
    const connection = { id: 'dd', sourceId: 'conn:dd', label: 'prod', type: 'datadog', mapped: true, sql: false };
    const panel = await openPanel({
      saved: { server: 'conn:dd', query: 'level:error' },
      first: {
        ...snapshot,
        events: [],
        servers: [{ id: 'conn:dd', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
        sessions: [],
        connections: [{ ...connection, agents: false, tailing: false, watching: [] }],
      },
    });
    const { page } = panel;
    await panel.post({
      type: 'connectionServices',
      connectionId: 'dd',
      range: '1h',
      services: [
        { name: 'checkout', count: 1200 },
        { name: 'payments', count: 40 },
        { name: 'payments api', count: 4 },
      ],
    });
    const box = page.getByRole('combobox', { name: 'Service', exact: true });
    const list = page.getByRole('listbox', { name: 'Services' });
    const search = page.getByRole('combobox', { name: 'Add a filter' });
    const chips = page.getByRole('group', { name: 'Active filters' });
    const options = list.getByRole('option');

    await box.click();
    await expect(list).toBeVisible();
    await expect(options).toHaveText(['checkout1,200 logs', 'payments40 logs', 'payments api4 logs']);
    await panel.fits('the Service list open');
    // Nothing covers the last service: a click there lands on it.
    const last = await options.last().boundingBox();
    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('[role="option"]')?.textContent,
      { x: last!.x + last!.width / 2, y: last!.y + last!.height / 2 },
    );
    expect(hit).toBe('payments api4 logs');

    await box.pressSequentially('pay');
    await expect(options).toHaveCount(2);
    await box.press('ArrowDown');
    await box.press('ArrowDown');
    await expect(box).toHaveAttribute('aria-activedescendant', 'connectionService-1');
    await box.press('Enter');
    await expect(list).toBeHidden();
    await expect(box).toHaveValue('payments api');
    await expect(search).toHaveValue('level:error service:"payments api"');

    await box.press('Escape');
    await box.click();
    await options.filter({ hasText: 'checkout' }).click();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('checkout');
    await expect(search).toHaveValue('level:error service:checkout');

    // A filter typed but not entered goes with the service; one that is not valid stays in the box.
    await search.click();
    await search.fill('env:prod');
    await box.click();
    await options.filter({ hasText: 'payments api' }).click();
    await expect(chips).toContainText('env:prod');
    await search.click();
    await search.fill('"unclosed');
    await box.click();
    await options.filter({ hasText: 'checkout' }).click();
    await expect(box).toHaveValue('checkout');
    await expect(search).toHaveValue('"unclosed');
    await expect(chips).toContainText('checkout');
  });
});

test.describe('the search suggestions', () => {
  test('take the arrow keys and Enter or a click, and are not cut off', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    const box = page.getByRole('combobox', { name: 'Add a filter' });
    const list = page.getByRole('listbox', { name: 'Filter suggestions' });
    const options = list.getByRole('option');
    /** Answers the panel's request for suggestions for what is typed. */
    const answer = async (fields: string[], values: { value: string; count: number }[] = []) => {
      await expect
        .poll(async () => (await panel.posted()).filter((message) => message.type === 'autocomplete').at(-1)?.input)
        .toBe(await box.inputValue());
      const asked = (await panel.posted()).filter((message) => message.type === 'autocomplete').at(-1)!;
      await panel.post({ type: 'autocomplete', input: asked.input, serverId: asked.serverId, fields, values });
    };

    await box.click();
    await box.pressSequentially('app');
    await answer(['appname', 'status']);
    await expect(options).toHaveText(['appname:', 'status:']);
    await panel.fits('the search suggestions open');
    const first = await options.first().boundingBox();
    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('[role="option"]')?.textContent,
      { x: first!.x + first!.width / 2, y: first!.y + first!.height / 2 },
    );
    expect(hit).toBe('appname:');

    // A field name picked with the keys stays to be finished, and its values are suggested.
    await box.press('ArrowDown');
    await expect(box).toHaveAttribute('aria-activedescendant', 'search-0');
    await box.press('Enter');
    await expect(box).toHaveValue('appname:');
    await expect(list).toBeHidden();
    await answer(['appname'], [{ value: 'prod', count: 3 }]);
    // A whole term picked with a click is applied, and focus stays in the box.
    await options.filter({ hasText: 'prod' }).click();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('');
    await expect(page.getByRole('group', { name: 'Active filters' })).toContainText('appname');
    await expect(list).toBeHidden();
  });

  test('keep the highlighted one when they are refreshed, and stay closed when the answer comes after the box is left', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    const box = page.getByRole('combobox', { name: 'Add a filter' });
    const list = page.getByRole('listbox', { name: 'Filter suggestions' });
    const reply = { type: 'autocomplete', input: 'app', values: [] };

    await box.click();
    await box.pressSequentially('app');
    await panel.post({ ...reply, fields: ['appname', 'status'] });
    await expect(list).toBeVisible();
    await box.press('ArrowDown');
    await box.press('ArrowDown');
    await expect(box).toHaveAttribute('aria-activedescendant', 'search-1');
    await panel.post({ ...reply, fields: ['apptype', 'appname', 'status'] });
    await expect(box, 'the same suggestion stays highlighted').toHaveAttribute('aria-activedescendant', 'search-2');

    await page.locator('#logs').click();
    await expect(list).toBeHidden();
    await panel.post({ ...reply, fields: ['appname'] });
    await expect(list).toBeHidden();
  });
});

test.describe('the metric name suggestions', () => {
  test('narrow as you type, take the arrow keys and Enter, and are not cut off', async ({ openPanel }) => {
    const connection = { id: 'dd', sourceId: 'conn:dd', label: 'prod', type: 'datadog', mapped: true, sql: false };
    const panel = await openPanel({
      first: { ...snapshot, connections: [{ ...connection, agents: false, tailing: false, watching: [] }] },
    });
    const { page } = panel;
    await page.getByRole('tab', { name: 'Metrics' }).click();
    const box = page.getByRole('combobox', { name: 'Metric query' });
    const list = page.getByRole('listbox', { name: 'Metric names' });
    const options = list.getByRole('option');

    await box.click();
    await box.pressSequentially('avg:trace');
    await expect
      .poll(async () => (await panel.posted()).find((message) => message.type === 'metricNames'))
      .toEqual({ type: 'metricNames', connectionId: 'dd', search: 'trace' });
    await panel.post({
      type: 'metricNames',
      connectionId: 'dd',
      search: 'trace',
      names: ['trace.http.request.duration', 'trace.http.request.hits'],
    });
    await expect(options).toHaveText(['trace.http.request.duration', 'trace.http.request.hits']);
    await panel.fits('the metric names open');
    const last = await options.last().boundingBox();
    const hit = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('[role="option"]')?.textContent,
      { x: last!.x + last!.width / 2, y: last!.y + last!.height / 2 },
    );
    expect(hit).toBe('trace.http.request.hits');

    await box.pressSequentially('.http.request.h');
    await expect(options).toHaveText(['trace.http.request.hits']);
    await box.press('ArrowDown');
    await box.press('Enter');
    await expect(box).toHaveValue('avg:trace.http.request.hits');
    await expect(list).toBeHidden();
    expect((await panel.posted()).some((message) => message.type === 'metricQuery')).toBe(false);

    // Enter with none highlighted runs the query and closes the list.
    await box.fill('avg:trace');
    await expect(options).toHaveCount(2);
    await box.press('Enter');
    await expect(list).toBeHidden();
  });
});

test.describe('the Analyze charts', () => {
  test('arrow keys move one crosshair through both time charts, and a drag across the bars hides it', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await panel.post(analysis);
    const tooltip = page.locator('#analysisContent .chart-tooltip');
    const lines = page.locator('#analysisContent .crosshair-line[visibility="visible"]');
    const latency = page.locator('#analysisContent .latency-chart');
    await latency.focus();
    await expect(tooltip, 'focus shows the newest bucket').toBeVisible();
    await expect(tooltip).toContainText(/\d\d:\d\d – \d\d:\d\d/);
    await expect(tooltip).toContainText('Average149 ms');
    await expect(lines, 'a line in each chart').toHaveCount(2);
    await page.keyboard.press('ArrowLeft');
    await expect(tooltip).toContainText('Average146 ms');
    await expect(tooltip).toContainText('p95398 ms');
    await page.keyboard.press('Home');
    await expect(tooltip).toContainText('Errors6');
    await expect(tooltip).toContainText('Other14');
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    await expect(lines).toHaveCount(0);

    // The pointer moves it too, and dragging out a window hides it until the drag ends.
    const volume = page.locator('#analysisContent .volume-chart');
    const box = (await volume.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2);
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText('Click to show these logs');
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2, { steps: 4 });
    await expect(tooltip).toBeHidden();
    await page.mouse.up();
    await expect(page.locator('#analysisContent .volume-selection-bar'), 'the window is offered').toBeVisible();
    await panel.fits('a window chosen on the volume chart');
  });
});

test.describe('markers and followed values', () => {
  /** The first snapshot's rows with times, and a marker between the 10th and 11th of them. */
  const timed = (markers: object[] = [{ id: 5, at: 1_000_000 + 10_500, label: 'Saved checkout.ts' }]) => ({
    ...snapshot,
    newestFirst: false,
    markers,
    events: snapshot.events.map((event, index) => ({ ...event, timestampMs: 1_000_000 + (index + 1) * 1000 })),
  });
  const rowsAndMarkers = (panel: Panel) =>
    panel.page
      .locator('#logs tr.event-row, #logs tr.marker-row')
      .evaluateAll((rows) =>
        rows.map((r) =>
          (r as HTMLElement).dataset.marker ? `m${(r as HTMLElement).dataset.marker}` : (r as HTMLElement).dataset.id,
        ),
      );

  test('a marker is a thin full-width divider between rows, and right-click removes it or filters to after it', async ({
    openPanel,
  }) => {
    const panel = await openPanel({ first: timed() });
    const { page } = panel;
    const ids = await rowsAndMarkers(panel);
    expect(ids.indexOf('m5'), 'between the 10th and 11th rows').toBe(10);
    const marker = page.locator('#logs tr.marker-row');
    await expect(marker.locator('.marker-label')).toContainText('Saved checkout.ts');
    const [row, line, table] = await Promise.all([
      page.locator('#logs tr.event-row').first().boundingBox(),
      marker.boundingBox(),
      page.locator('#eventsTable').boundingBox(),
    ]);
    expect(Math.abs(line!.height - row!.height), 'as tall as a row, so scrolling stays exact').toBeLessThan(1.5);
    expect(line!.width, 'across the table').toBeGreaterThanOrEqual(table!.width - 2);

    await marker.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Remove marker' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Show logs after this' }).click();
    await expect
      .poll(async () => (await panel.posted()).filter((message) => message.type === 'snapshot').at(-1)?.query)
      .toBe('timestamp:[1970-01-01T00:16:50.500Z TO *]');
    await marker.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove marker' }).click();
    expect(await panel.posted()).toContainEqual({ type: 'removeMarker', id: 5 });
    await panel.post(timed([]));
    await expect(marker).toHaveCount(0);
  });

  test('m in the table and Add marker ask for a marker', async ({ openPanel }) => {
    const panel = await openPanel({ first: timed([]) });
    const { page } = panel;
    await page.locator('#logs tr.event-row .message-button').first().focus();
    await page.keyboard.press('m');
    await page.locator('#viewButton').click();
    await page.getByRole('button', { name: 'Add marker' }).click();
    const added = (await panel.posted()).filter((message) => message.type === 'addMarker');
    expect(added).toHaveLength(2);
  });

  test('Color by this value adds a value rule, listed by its value, that rows then show', async ({ openPanel }) => {
    const panel = await openPanel({ first: timed([]) });
    const { page } = panel;
    await page.locator('#logs tr.event-row td[data-column="base:level"]').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Color by this value' }).click();
    const requests = (await panel.posted()).filter((message) => message.type === 'snapshot');
    expect(requests.at(-1)?.highlights).toEqual([{ field: 'level', value: 'error' }]);
    await panel.post({
      ...timed([]),
      events: timed([]).events.map((event) => ({ ...event, highlight: 0 })),
    });
    await expect(page.locator('#logs tr.event-row[data-hl="yellow"]').first()).toBeVisible();
    await page.locator('#viewButton').click();
    await expect(page.locator('#highlightList .highlight-query')).toHaveText('level = error');
  });
});

test('a filter keeps the search box to one line in a bottom panel of ordinary width', async ({ openPanel }) => {
  for (const width of [1200, 1280, 1400]) {
    const { page, post } = await openPanel();
    await page.setViewportSize({ width, height: 370 });
    await post({ ...snapshot, applyQuery: 'level:error' });
    await expect(page.getByRole('group', { name: 'Active filters' })).toContainText('level:error');
    const box = await page.locator('#searchEditor').boundingBox();
    expect(box!.height, `at ${width}px`).toBeLessThan(40);
  }
});
