import { countSummary, groupedSummary, snapshot } from './data';
import { expect, test, type Panel } from './panel';

// The summary a search ends in, in place of the rows, at each panel size (the projects in playwright.config.ts): it fits,
// and the keyboard works it from the search box to a group's logs and back.

const SEARCH = 'level:info | p95(durationMs) by service, method';

const requests = async (panel: Panel) => (await panel.posted()).filter((message) => message.type === 'aggregate');
/** Answers the panel's newest request, as the host does. */
async function answer(panel: Panel, result: unknown): Promise<void> {
  await panel.post({ type: 'aggregate', requestId: (await requests(panel)).at(-1)!.requestId, result });
}
/** Answers the newest request for rows, which the panel waits for before it asks again. */
async function rows(panel: Panel): Promise<void> {
  const requestId = (await panel.posted()).filter((message) => message.type === 'snapshot').at(-1)!.requestId;
  await panel.post({ ...snapshot, requestId });
}
const boxOf = (panel: Panel) => panel.page.getByRole('combobox', { name: 'Add a filter' });

test('a table of groups fits, with its headings, bars, and trends, and more of them on request', async ({
  openPanel,
}) => {
  const panel = await openPanel({ saved: { query: SEARCH } });
  const { page } = panel;
  await answer(panel, groupedSummary(50, 210));
  const table = page.getByRole('table', { name: 'p95(durationMs) by service, method' });
  await expect(table).toBeVisible();
  await expect(page.locator('#eventsTable'), 'the rows give way').toBeHidden();
  await expect(table.getByRole('columnheader', { name: 'service' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /p95/ })).toHaveAttribute('aria-sort', 'descending');
  await expect(table.getByRole('rowheader', { name: 'service-0' })).toBeVisible();
  await expect(table.getByRole('row').nth(1).getByRole('cell', { name: '2.71 s' })).toBeVisible();
  await panel.fits('a summary by two fields');
  // A long value is cut to its column, and its whole text is in the tooltip.
  const long = page.getByRole('button', { name: /a-service-with/ });
  const [name, column] = [await long.boundingBox(), await table.getByRole('rowheader').nth(1).boundingBox()];
  expect(name!.width).toBeLessThanOrEqual(column!.width);

  await expect(page.getByText('50 of 210 groups. The other 160 hold 1,600 logs.')).toBeAttached();
  await page.getByRole('button', { name: 'Show 200' }).click();
  expect((await requests(panel)).at(-1)!.limit).toBe(200);
  await answer(panel, groupedSummary(200, 210));
  await expect(table.getByRole('rowheader')).toHaveCount(200);
  await expect(page.getByRole('button', { name: 'service-50', exact: true })).toBeFocused();
  await panel.fits('200 groups');
});

test('one number fits with its chart, and its buttons in reach', async ({ openPanel }) => {
  const panel = await openPanel({ saved: { query: 'level:error | count' } });
  const { page } = panel;
  await answer(panel, countSummary);
  await expect(page.getByText('42', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'count over 30m, from 0 to 6' })).toBeVisible();
  await panel.fits('one number');
  await page.getByRole('button', { name: 'Show logs', exact: true }).click();
  await expect(page.locator('#eventsTable')).toBeVisible();
  await panel.fits('its logs');
  await page.getByRole('button', { name: 'Show summary' }).click();
  await expect(page.getByText('42', { exact: true })).toBeVisible();
});

test('the keyboard types a summary, moves through its groups, opens one, and comes back', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const box = boxOf(panel);
  await box.focus();
  await page.keyboard.type('level:info | ');
  await expect
    .poll(async () => (await panel.posted()).filter((message) => message.type === 'autocomplete').at(-1)?.input)
    .toBe('level:info | ');
  await panel.post({ type: 'autocomplete', input: 'level:info | ', fields: ['service'], values: [] });
  const list = page.getByRole('listbox', { name: 'Filter suggestions' });
  await expect(list.getByRole('option')).toHaveCount(8);
  await expect(list.getByRole('option', { name: 'p95( ) 95% are at or below' })).toBeAttached();
  for (let press = 0; press < 7; press++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(box, 'a function waits for its field').toHaveValue('level:info | p95(');
  await expect(box).toBeFocused();
  await page.keyboard.type('durationMs) by service, method');
  await page.keyboard.press('Enter');
  await rows(panel);
  await answer(panel, groupedSummary(3));

  const group = (index: number) => page.getByRole('button', { name: `service-${index}`, exact: true });
  await page.getByRole('button', { name: 'Copy table' }).focus();
  await page.keyboard.press('Tab');
  await expect(group(0), 'one stop for all the groups').toBeFocused();
  await page.keyboard.press('End');
  await expect(group(2)).toBeFocused();
  await panel.fits('the last group focused');
  // New numbers replace the rows under the focus.
  await answer(panel, groupedSummary(4));
  await expect(group(2)).toBeFocused();
  await page.keyboard.press('Enter');
  await rows(panel);
  await expect(page.locator('#eventsTable')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit filter: service:"service-2"' })).toBeAttached();
  await panel.fits('the logs of a group');
  const back = page.getByRole('button', { name: 'Back to all groups' });
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(group(0)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Edit filter: service:/ })).toHaveCount(0);
});

test('a mistake shows under the search box, whole, with the last result below it', async ({ openPanel }) => {
  const panel = await openPanel({ saved: { query: SEARCH } });
  const { page } = panel;
  await answer(panel, groupedSummary(3));
  await boxOf(panel).fill('| median(durationMs) by service');
  await page.keyboard.press('Enter');
  const error = page.getByRole('alert').filter({ hasText: 'Unknown function "median"' });
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(error).toContainText('The last result stays below until the search is fixed.');
  await expect(page.getByRole('table', { name: 'p95(durationMs) by service, method' })).toBeAttached();
  await panel.fits('an error under the search box');
});

test('a table is copied as tab-separated text', async ({ openPanel, page }) => {
  await page.addInitScript(() => {
    const copied: string[] = [];
    Object.assign(window, { copied });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: (text: string) => Promise.resolve(void copied.push(text)) },
    });
  });
  const panel = await openPanel({ saved: { query: SEARCH } });
  await answer(panel, groupedSummary(1));
  await page.getByRole('button', { name: 'Copy table' }).click();
  await expect(page.locator('#summaryStatus')).toHaveText('Copied');
  await panel.fits('Copied');
  expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([
    'service\tmethod\tp95(durationMs)\tLogs\nservice-0\tGET\t2706\t10',
  ]);
});
