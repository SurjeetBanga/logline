import type { Page } from '@playwright/test';
import { agentsMessage } from './data';
import { expect, test } from './panel';

// The Agents view of the side bar in a real browser, at each size of the layout checks: the switch between usage
// periods, and the bar for each day under an agent's name.

const period = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Usage period' }).getByRole('button', { name, exact: true });
const agent = (page: Page, name: string) => page.getByRole('region', { name });

/** Fails when the view scrolls sideways, or a period's name is cut off. */
async function fitsAcross(page: Page, step: string): Promise<void> {
  const { scroll, client, cut } = await page.evaluate(() => ({
    scroll: document.scrollingElement!.scrollWidth,
    client: document.scrollingElement!.clientWidth,
    cut: [...document.querySelectorAll<HTMLElement>('.period, .agent-name, .days-foot > *')]
      .filter((node) => node.scrollWidth > node.clientWidth && getComputedStyle(node).display !== 'inline')
      .map((node) => node.textContent),
  }));
  expect(scroll, `${step}: the view is ${scroll}px wide in ${client}px`).toBeLessThanOrEqual(client);
  expect(cut, `${step}: text cut off`).toEqual([]);
}

test('the switch shows each period, with a bar for each of its days to one scale', async ({ openPanel }) => {
  const panel = await openPanel({ agents: true, first: agentsMessage('month', '30days') });
  const { page } = panel;
  await expect(period(page, 'This month')).toHaveAttribute('aria-pressed', 'true');
  await expect(agent(page, 'Claude Code')).toContainText('· this month · ≈ $');
  for (const [name, count] of [
    ['This month', 20],
    ['7 days', 7],
    ['30 days', 30],
  ] as const) {
    await period(page, name).click();
    await expect(period(page, name)).toHaveAttribute('aria-pressed', 'true');
    await expect(agent(page, 'Claude Code').locator('.day')).toHaveCount(count);
    await expect(agent(page, 'Claude Code').getByRole('img')).toHaveAccessibleName(/^Claude Code, cost per day, /);
    // The largest day fills the strip, and the smallest use still shows more than a day without any.
    const heights = async (of: string) =>
      (await agent(page, of).locator('.day-bar').all()).length
        ? agent(page, of)
            .locator('.day-bar')
            .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().height))
        : [];
    const claude = await heights('Claude Code');
    const codex = await heights('Codex');
    expect(Math.max(...claude)).toBeGreaterThan(26);
    expect(Math.max(...codex), 'one scale for both').toBeLessThan(Math.max(...claude) / 2);
    expect(Math.min(...codex.filter((height) => height > 1.5))).toBeGreaterThanOrEqual(2);
    expect(Math.min(...codex)).toBeCloseTo(1, 0);
    await fitsAcross(page, name);
  }
  await period(page, 'Today').click();
  await expect(page.locator('.day')).toHaveCount(0);
  await expect(agent(page, 'Claude Code')).toContainText('today · 97% cache');
  await expect(page.getByRole('progressbar', { name: 'Codex 5h limit used' })).toBeVisible();
  expect((await panel.posted()).at(-1)).toMatchObject({ type: 'filter', filter: { period: 'today' } });
});

test('the keyboard stays on the period it chose, through new usage too', async ({ openPanel }) => {
  const panel = await openPanel({ agents: true, first: agentsMessage() });
  const { page } = panel;
  await period(page, 'This month').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(period(page, '7 days')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(period(page, '7 days')).toHaveAttribute('aria-pressed', 'true');
  await expect(period(page, '7 days')).toBeFocused();
  await panel.post(agentsMessage('week'));
  await expect(period(page, '7 days')).toBeFocused();
});

test("a day's whole height shows its tooltip, however short its bar", async ({ openPanel }) => {
  const panel = await openPanel({ agents: true, first: agentsMessage('week') });
  const { page } = panel;
  const day = agent(page, 'Codex').locator('.day').nth(1);
  await day.scrollIntoViewIfNeeded();
  await day.hover({ position: { x: 3, y: 2 } });
  await expect(page.getByRole('tooltip')).toHaveText(/^\w+, \w+ \d+ · ≈ \$\d+(\.\d+)? · [\d.]+[kM] tok$/);
});

test('with only today read there is no switch', async ({ openPanel }) => {
  const { page } = await openPanel({ agents: true, first: agentsMessage('month', 'today') });
  await expect(agent(page, 'Claude Code')).toContainText('today · 97% cache');
  await expect(page.getByRole('group', { name: 'Usage period' })).toHaveCount(0);
});
