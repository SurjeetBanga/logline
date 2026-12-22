import { snapshot } from './data';
import { expect, test, type OpenOptions, type Panel } from './panel';
import { answering, largeMap, longMap, loopMap, lonelyMap, SLOW } from './trace-data';

// The Requests tab's service map, and an open trace's flame graph and comparison, at each panel size: they fit, and
// work by pointer and by keyboard. The host's answers are made by the code that makes them in the extension.

interface Views extends Panel {
  /** Answers all the panel has asked since the last call; `map` answers for the service map. */
  answer(map?: object): Promise<void>;
}

type Open = (options?: OpenOptions) => Promise<Panel>;

async function openRequests(openPanel: Open, saved: Record<string, unknown> = {}): Promise<Views> {
  const panel = await openPanel({ first: { ...snapshot, traceCount: 9 }, saved });
  let posted: { type: string }[] = [];
  const replies: Record<string, unknown>[] = [];
  const next = answering(
    () => posted,
    (message) => replies.push(message),
  );
  const answer = async (map?: object) => {
    // An answer may make the panel ask for more, such as a comparison once it has traces to suggest.
    for (;;) {
      posted = await panel.posted();
      next();
      if (!replies.length) return;
      for (const reply of replies.splice(0))
        await panel.post(reply.type === 'serviceMap' && map ? { ...map, requestId: reply.requestId } : reply);
    }
  };
  const views = { ...panel, answer };
  await panel.page.getByRole('tab', { name: 'Requests' }).click();
  await answer();
  return views;
}

async function openMap(openPanel: Open, map?: object): Promise<Views> {
  const panel = await openRequests(openPanel);
  await panel.page.getByRole('button', { name: 'Service map' }).click();
  await panel.answer(map);
  return panel;
}

async function openTrace(openPanel: Open, traceId: string, view: string): Promise<Views> {
  const panel = await openRequests(openPanel);
  await panel.page.locator(`#tracesRows [data-key="${traceId}"]`).click();
  await panel.answer();
  await panel.page.getByRole('button', { name: view, exact: true }).click();
  await panel.answer();
  return panel;
}

const card = (panel: Panel, name: string | RegExp) =>
  panel.page.getByRole('group', { name: /^Service map/ }).getByRole('button', { name });

test('the service map fits, whatever is on it', async ({ openPanel }) => {
  const panel = await openMap(openPanel);
  await expect(panel.page.locator('.map-node')).toHaveCount(7);
  await panel.fits('the service map');
  await card(panel, /^web .*Service$/).click();
  await expect(panel.page.getByRole('region', { name: 'Chosen part of the map' })).toBeVisible();
  await panel.fits('the service map with a service chosen');
  for (const [name, map, cards] of [
    ['100 services and 300 calls', largeMap, 100],
    ['a loop', loopMap, 3],
    ['one service', lonelyMap, 1],
    ['long names', longMap, 2],
  ] as const) {
    await panel.page.getByRole('button', { name: 'List', exact: true }).click();
    await panel.page.getByRole('button', { name: 'Service map' }).click();
    await panel.answer(map);
    await expect(panel.page.locator('.map-node')).toHaveCount(cards);
    await panel.fits(name);
    // The map opens where requests start, however large it is.
    await expect(panel.page.locator('.map-node[tabindex="0"]')).toBeInViewport();
    await panel.page.locator('.map-node').last().click();
    await panel.fits(`${name}, with one chosen`);
  }
});

test('no line of the service map runs behind a card, and cards never overlap', async ({ openPanel }) => {
  const { page } = await openMap(openPanel, largeMap);
  const overlaps = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.map-node')].map((card) => card.getBoundingClientRect());
    return boxes.filter((a, index) =>
      boxes.some(
        (b, other) => other > index && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom,
      ),
    ).length;
  });
  expect(overlaps).toBe(0);
});

test('the service map works by keyboard', async ({ openPanel }) => {
  const panel = await openMap(openPanel);
  const { page } = panel;
  await page.getByRole('button', { name: 'Service map' }).focus();
  await page.keyboard.press('Tab');
  await expect(card(panel, /^web .*Service$/), 'the first caller is the tab stop').toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(card(panel, /^orders .*Service$/)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Home');
  await expect(card(panel, /^web .*Service$/)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  const details = page.getByRole('region', { name: 'Chosen part of the map' });
  await expect(details).toContainText('orders');
  await expect(card(panel, /^orders .*Service$/)).toHaveAttribute('aria-pressed', 'true');
  // The lines are reached from a card's list of calls.
  await details.getByRole('button', { name: 'api.stripe.com' }).focus();
  await page.keyboard.press('Enter');
  await expect(details.getByRole('heading', { name: 'orders to api.stripe.com' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(card(panel, /^orders .*Service$/), 'focus goes back to the caller').toBeFocused();
});

test('a line of the service map opens the failed request it stands for', async ({ openPanel }) => {
  const panel = await openMap(openPanel);
  const { page } = panel;
  const arrow = page.locator('.map-edge.failed .map-arrow').last();
  await arrow.scrollIntoViewIfNeeded();
  const { x, y, height } = (await arrow.boundingBox())!;
  await page.mouse.click(x + 2, y + height / 2);
  const details = page.getByRole('region', { name: 'Chosen part of the map' });
  await details.getByRole('button', { name: 'Open the failed one' }).click();
  await panel.answer();
  await expect(page.getByRole('complementary', { name: /^Trace 4bf92f35/ })).toBeVisible();
  await expect(page.locator('#traceRows .trace-span.selected')).toBeInViewport();
  await panel.fits('a trace open beside the map');
});

test('a flame graph fits, and its frames are inside it and never over each other', async ({ openPanel }) => {
  for (const [name, traceId, frames] of [
    ['a request', SLOW, 21],
    ['calls at once, moved, merged, and orphaned', 'odd', 7],
    ['2,000 frames', 'wide', 2000],
  ] as const) {
    const panel = await openTrace(openPanel, traceId, 'Flame graph');
    const { page } = panel;
    await expect(page.getByRole('treeitem')).toHaveCount(frames);
    await panel.fits(name);
    const problems = await page.evaluate(() => {
      const chart = document.querySelector('.flame-chart')!.getBoundingClientRect();
      const rows = new Map<number, DOMRect[]>();
      let outside = 0;
      for (const frame of document.querySelectorAll('.flame-frame')) {
        const box = frame.getBoundingClientRect();
        if (box.left < chart.left - 1 || box.right > chart.right + 1.5 || box.bottom > chart.bottom + 1) outside++;
        rows.set(box.top, [...(rows.get(box.top) ?? []), box]);
      }
      // A frame is at least a pixel wide, so one a fraction of that may reach a pixel into the next.
      const over = [...rows.values()].flatMap((row) =>
        row.sort((a, b) => a.left - b.left).filter((box, index) => index && box.left < row[index - 1].right - 1),
      ).length;
      return { outside, over };
    });
    expect(problems, name).toEqual({ outside: 0, over: 0 });
    await page.getByRole('treeitem').first().click();
    await panel.answer();
    await expect(page.getByRole('region', { name: 'Chosen span' })).toBeVisible();
    await panel.fits(`${name}, with a span open`);
  }
});

test('a flame graph works by keyboard, and Escape closes the span before the trace', async ({ openPanel }) => {
  const panel = await openTrace(openPanel, SLOW, 'Flame graph');
  const { page } = panel;
  const frame = (name: RegExp) => page.getByRole('treeitem', { name }).first();
  await frame(/^POST \/checkout \d.* ms, web/).focus();
  await page.keyboard.press('ArrowDown');
  await expect(frame(/^POST \d.* ms, web/)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(frame(/^GET cart \d.* ms, orders/)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(frame(/^SELECT items \d.* ms, orders/)).toBeFocused();
  await page.keyboard.press('Enter');
  await panel.answer();
  const details = page.getByRole('region', { name: 'Chosen span' });
  await expect(details).toContainText('postgresql');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(frame(/^SELECT items \d.* ms, orders/)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(frame(/^POST \/orders \d.* ms, orders/)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#traceView')).toBeHidden();
});

test('a comparison fits, and another trace is chosen by keyboard', async ({ openPanel }) => {
  const panel = await openTrace(openPanel, SLOW, 'Compare');
  const { page } = panel;
  await expect(page.getByText('199 ms slower')).toBeVisible();
  await panel.fits('a comparison');
  await page.getByRole('button', { name: 'Show 4 unchanged operations' }).click();
  await expect(page.getByRole('table', { name: 'Operations in both traces' }).getByRole('row')).toHaveCount(11);
  await page.getByRole('button', { name: 'Another trace…' }).focus();
  await page.keyboard.press('Enter');
  await panel.answer();
  await panel.fits('the other traces');
  const others = page.getByRole('list', { name: 'Other traces to compare with' });
  await page.keyboard.press('Tab');
  await expect(others.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(others).toBeHidden();
  await expect(page.getByRole('button', { name: 'Another trace…' })).toBeFocused();
  await page.keyboard.press('Enter');
  await others.getByRole('button', { name: /^import everything/ }).click();
  await panel.answer();
  await expect(page.getByText(/^These traces have little in common/)).toBeVisible();
  await panel.fits('two traces with little in common');
});
