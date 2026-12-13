import { snapshot } from './data';
import { expect, test, type Panel } from './panel';

// Asking agents from the Logs panel with a real pointer, keyboard, and focus: the Ask agent panel, Fix on an error
// row, rows picked together, and the banner of a fix in progress.

const row = (panel: Panel, id: number) => panel.page.locator(`#logs tr.event-row[data-id="${id}"]`);
const message = (id: number) => `GET /api/items/${20 - id} 200`;
const messageButton = (panel: Panel, id: number) => row(panel, id).getByRole('button', { name: message(id) });
const last = async (panel: Panel, type: string) =>
  (await panel.posted()).filter((posted) => posted.type === type).at(-1);

test('Ask agent opens its panel, leads with the workflows, and hands one to an agent', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const button = page.locator('#shareAgent');
  await expect(button).toHaveText('Ask agent');
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Ask an agent' });
  await expect(dialog).toBeVisible();
  expect(await last(panel, 'shareWithAgent'), 'opening the panel shares nothing').toBeUndefined();
  await expect(dialog.getByRole('button', { name: 'Reproduce production error' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Fix errors in view' }).click();
  await expect(dialog).toBeHidden();
  expect(await last(panel, 'askAgent')).toMatchObject({ workflow: 'triage' });

  await panel.post({
    ...snapshot,
    agentSharing: { active: true, scope: 'all', revision: 2, sources: [] },
    agentClients: ['Claude Code'],
  });
  await expect(button).toHaveText('Shared · Claude Code reading');
  await expect(button.locator('.share-dot')).toBeVisible();
  await button.click();
  await expect(dialog.getByRole('button', { name: 'Stop sharing' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await button.click();
  await dialog.getByRole('button', { name: 'Agents and production access…' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#aiSection')).toContainText('Claude Code');
});

test('an error row shows Fix on hover and to the keyboard, and Fix hands the error over', async ({ openPanel }) => {
  const panel = await openPanel();
  // Every fifth event is an error: 20, 15, 10, and 5.
  await row(panel, 20).hover();
  const fix = row(panel, 20).getByRole('button', { name: '✦ Fix' });
  await expect(fix).toBeVisible();
  await expect(row(panel, 19).getByRole('button', { name: '✦ Fix' })).toHaveCount(0);
  await fix.click();
  expect(await last(panel, 'investigate')).toEqual({ type: 'investigate', id: 20, from: 'row' });
  await expect(panel.page.locator('#inspector'), 'Fix does not open the row').toBeHidden();

  await panel.page.mouse.move(0, 0);
  await messageButton(panel, 15).focus();
  await panel.page.keyboard.press('Tab');
  await expect(row(panel, 15).getByRole('button', { name: '✦ Fix' })).toBeFocused();
});

test('Cmd or Ctrl click and Shift pick rows, the bar sends or copies them, and Escape clears them', async ({
  openPanel,
}) => {
  const panel = await openPanel();
  const { page } = panel;
  const bar = page.getByRole('toolbar', { name: 'Picked rows' });
  await expect(bar).toBeHidden();
  await messageButton(panel, 19).click({ modifiers: ['ControlOrMeta'] });
  await expect(row(panel, 19)).toHaveClass(/\bpicked\b/);
  await expect(page.locator('#inspector'), 'a picked row does not open').toBeHidden();
  await messageButton(panel, 17).click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('3 selected');
  await bar.getByRole('button', { name: '✦ Send to agent' }).click();
  expect(await last(panel, 'sendEvents')).toEqual({ type: 'sendEvents', ids: [17, 18, 19] });
  await bar.getByRole('button', { name: 'Copy' }).click();
  expect(await last(panel, 'copyEvents')).toEqual({ type: 'copyEvents', ids: [17, 18, 19] });

  await messageButton(panel, 17).focus();
  await page.keyboard.press('Shift+ArrowUp');
  await expect(bar).toContainText('4 selected');
  await expect(messageButton(panel, 16)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(bar).toBeHidden();
  await expect(page.locator('#logs tr.picked')).toHaveCount(0);

  await messageButton(panel, 18).click();
  await expect(row(panel, 18), 'a plain click still opens the row').toHaveClass(/\bselected\b/);
});

test('a fix in progress shows as a banner above the table', async ({ openPanel }) => {
  const panel = await openPanel();
  const { page } = panel;
  const fix = { id: '1', message: 'TypeError: cannot read id', agent: 'Claude Code', phase: 'failing' };
  await panel.post({ ...snapshot, agentAsk: { fixes: [{ ...fix, files: 1, source: 'api', at: Date.now() }] } });
  const banner = page.getByRole('region', { name: 'Fix in progress' });
  await expect(banner).toContainText('Fixing ‘TypeError: cannot read id’ with Claude Code');
  await expect(banner).toContainText('Still failing');
  await banner.getByRole('button', { name: 'Send back' }).click();
  expect(await last(panel, 'fixAction')).toEqual({ type: 'fixAction', id: '1', action: 'again' });
  await panel.post(snapshot);
  await expect(banner).toBeHidden();
});
