import { analysis } from './data';
import { expect, test } from './panel';

// The Analyze tab's section chrome: collapsing, the jump bar, the filter, and the copy menu.

test.describe('the Analyze sections', () => {
  test('a collapsed section stays collapsed after a reload', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await panel.post(analysis);
    const toggle = page.getByRole('button', { name: 'Error groups', exact: false }).first();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#analysisContent .group-row').first()).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#analysisContent [data-section="errors"] .section-body')).toBeHidden();
    await panel.fits('a section collapsed');
    await page.reload();
    await panel.post(analysis);
    await expect(page.locator('#analysisContent [data-section="errors"] .section-toggle')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.locator('#analysisContent [data-section="errors"] .section-body')).toBeHidden();
  });

  test('a chip in the jump bar scrolls to its section, and the bar wraps without scrolling the page', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.setViewportSize({ width: 360, height: 500 });
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await panel.post(analysis);
    const content = page.locator('#analysisContent');
    await expect(content.locator('.jump-chip').first()).toBeVisible();
    await panel.fits('the jump bar at a narrow width');
    await content.locator('.jump-chip[data-jump="patterns"]').click();
    const section = content.locator('[data-section="patterns"]');
    await expect(section).toBeInViewport();
    const gap = await section.evaluate(
      (element) =>
        element.getBoundingClientRect().top - document.querySelector('.analysis-nav')!.getBoundingClientRect().bottom,
    );
    expect(gap, 'the section is not hidden under the bar').toBeGreaterThanOrEqual(-1);
    await panel.fits('after jumping to Log patterns');
  });

  test('the filter narrows error groups and keeps focus and caret through a redraw', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await panel.post(analysis);
    const section = page.locator('#analysisContent [data-section="errors"]');
    await expect(section.locator('.group-row')).toHaveCount(2);
    const filter = section.getByRole('textbox', { name: 'Filter error groups…' });
    await filter.click();
    await page.keyboard.type('timeout');
    await expect(section.locator('.group-row')).toHaveCount(1);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    // The refresh as logs arrive draws the tab again.
    const requests = (await panel.posted()).filter((message) => message.type === 'analysis');
    await panel.post({ ...analysis, requestId: requests.at(-1)!.requestId });
    await expect(filter).toBeFocused();
    expect(await filter.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(5);
    await page.keyboard.type('X');
    await expect(section.locator('.analysis-empty')).toHaveText('No error groups match.');
    await expect(filter).toHaveValue('timeoXut');
  });

  test('the section menu opens by keyboard, moves with arrows, and Escape returns to its button', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'])
      .catch(() => undefined);
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await panel.post(analysis);
    const button = page.locator('[data-section="errors"] .menu-button');
    await button.focus();
    await page.keyboard.press('Enter');
    const markdown = page.getByRole('menuitem', { name: 'Copy as Markdown' });
    const csv = page.getByRole('menuitem', { name: 'Copy as CSV' });
    await expect(markdown, 'opening puts focus on the first item').toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(csv).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(markdown, 'the arrows wrap').toBeFocused();
    await page.keyboard.press('Escape');
    await expect(markdown).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(csv).toHaveCount(0);
    await expect(button, 'choosing returns focus to the button').toBeFocused();
  });
});
