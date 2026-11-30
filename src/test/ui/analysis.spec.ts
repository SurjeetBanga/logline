import { analysis, withContrast, withOperations } from './data';
import { expect, test, type Panel } from './panel';

const { from } = analysis.analysis.range;
/** The populated Analyze view, with a silence of 3m 20s at 12:06:40 and a shorter one. */
const withGaps = {
  ...analysis,
  analysis: {
    ...analysis.analysis,
    gaps: [
      { from: from + 400_000, to: from + 600_000, durationMs: 200_000 },
      { from: from + 1_000_000, to: from + 1_030_000, durationMs: 30_000 },
    ],
  },
};
/** Answers the panel's latest analysis request. */
async function answer(panel: Panel, message: typeof withGaps = withGaps) {
  const requests = (await panel.posted()).filter((posted) => posted.type === 'analysis');
  await panel.post({ ...message, requestId: requests.at(-1)!.requestId });
  return requests.at(-1)!;
}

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

  test('a window dragged out zooms in, with a breadcrumb that Back and Escape leave', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await answer(panel, analysis as typeof withGaps);
    const zoomBar = page.getByRole('navigation', { name: 'Zoom' });
    await expect(zoomBar).toBeHidden();
    const volume = page.locator('#analysisContent .volume-chart');
    /** Drags across the chart from a tenth of its width to two fifths, and holds the button down. */
    const drag = async () => {
      await volume.scrollIntoViewIfNeeded();
      const box = (await volume.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width * 0.1, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.4, y, { steps: 4 });
    };
    await drag();
    const selection = page.locator('#analysisContent .volume-selection-bar');
    await expect(selection, 'its length shows while dragging').toContainText(/selected · \d+m ·/);
    await page.mouse.up();
    await selection.getByRole('button', { name: 'Zoom' }).click();
    const zoomed = await answer(panel, analysis as typeof withGaps);
    expect(zoomed.from).toBeGreaterThan(from);
    expect(zoomed.to).toBeLessThan(analysis.analysis.range.to);
    await expect(zoomBar).toBeVisible();
    await expect(zoomBar).toContainText(/^All › \d\d:\d\d–\d\d:\d\d/);
    const back = zoomBar.getByRole('button', { name: 'Back' });
    await expect(back, 'Back takes focus').toBeFocused();
    await panel.fits('zoomed into a window');
    // A menu open takes Escape for itself; then Escape goes back a level, out to all the logs.
    await page.locator('[data-section="errors"] .menu-button').click();
    await expect(page.getByRole('menuitem', { name: 'Copy as Markdown' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: 'Copy as Markdown' })).toHaveCount(0);
    await expect(zoomBar).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(zoomBar).toBeHidden();
    const all = await answer(panel, analysis as typeof withGaps);
    expect(all.from).toBeUndefined();
    expect(all.requestId).toBe(Number(zoomed.requestId) + 1);
    // Back, by keyboard, leaves focus in Analyze.
    await drag();
    await page.mouse.up();
    await selection.getByRole('button', { name: 'Zoom' }).click();
    await answer(panel, analysis as typeof withGaps);
    await expect(back).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(zoomBar).toBeHidden();
    await answer(panel, analysis as typeof withGaps);
    await expect(page.locator('#analysisContent .jump-chip').first()).toBeFocused();
  });

  test('gaps are hatched and listed under the volume chart, and one zooms in to it', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await answer(panel);
    await expect(page.locator('#analysisContent .gap-band')).toHaveCount(2);
    const gap = page.getByRole('button', { name: /^No logs for 3m 20s at \d\d:\d\d:\d\d$/ });
    await expect(gap).toBeVisible();
    await expect(page.getByRole('button', { name: /^No logs for 30s at / })).toBeVisible();
    // The tooltip names the gap under the pointer.
    const volume = page.locator('#analysisContent .volume-chart');
    const box = (await volume.boundingBox())!;
    await page.mouse.move(box.x + box.width * (500 / 1_440), box.y + box.height / 2);
    await expect(page.locator('#analysisContent .chart-tooltip')).toContainText('No logs for3m 20s');
    await panel.fits('gaps under the volume chart');
    await gap.click();
    const zoomed = await answer(panel);
    expect(zoomed.from).toBe(from + 400_000 - 20_000);
    expect(zoomed.to).toBe(from + 600_000 + 20_000);
    await expect(page.getByRole('navigation', { name: 'Zoom' })).toBeVisible();
    await page.getByRole('navigation', { name: 'Zoom' }).getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByRole('navigation', { name: 'Zoom' })).toBeHidden();
  });

  test('the Requests table sorts by keyboard, and a row shows its logs', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await panel.post(withOperations);
    const names = () => page.locator('#analysisContent .op-name').allTextContents();
    expect(await names()).toEqual(['GET /orders/*', 'POST /pay', 'GET /health']);
    const heading = page.getByRole('table', { name: 'Requests by operation' }).getByRole('button', { name: 'Count' });
    await heading.focus();
    await page.keyboard.press('Enter');
    expect(await names()).toEqual(['GET /health', 'GET /orders/*', 'POST /pay']);
    await expect(heading, 'focus stays on the heading through the redraw').toBeFocused();
    await expect(page.getByRole('columnheader', { name: 'Count' })).toHaveAttribute('aria-sort', 'descending');
    await page.keyboard.press('Space');
    expect(await names()).toEqual(['POST /pay', 'GET /orders/*', 'GET /health']);
    await page.locator('#analysisContent .op-row').filter({ hasText: 'GET /orders/*' }).click();
    await expect(page.getByRole('tab', { name: 'Logs' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#searchChips')).toContainText('path:/orders/*');
  });

  test('what sets errors apart drills into a value, and Compare window asks what sets a window apart', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await answer(panel, withContrast as unknown as typeof withGaps);
    const section = page.locator('#analysisContent [data-section="contrast"]');
    await expect(section.getByRole('heading')).toHaveText('What sets errors apart');
    await expect(section.locator('.bar-row').first()).toContainText('region = eu-west-1');
    await expect(section.locator('.bar-row').first()).toContainText('5.1× more common');
    await page.locator('#analysisContent .jump-chip[data-jump="contrast"]').click();
    await expect(section).toBeInViewport();
    // Compare window, on a window dragged out of the volume chart.
    const volume = page.locator('#analysisContent .volume-chart');
    await volume.scrollIntoViewIfNeeded();
    const box = (await volume.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await page
      .locator('#analysisContent .volume-selection-bar')
      .getByRole('button', { name: 'Compare window' })
      .click();
    const window = { ...withContrast.analysis.contrast, focus: 'window' as const };
    const compared = await answer(panel, {
      ...withContrast,
      analysis: { ...withContrast.analysis, contrast: window },
    } as unknown as typeof withGaps);
    const focus = compared.focus as { from: number; to: number };
    expect(focus.from).toBeGreaterThan(from);
    expect(focus.to).toBeGreaterThan(focus.from);
    expect(compared.from, 'the whole range is still analyzed').toBeUndefined();
    await expect(section.getByRole('heading')).toHaveText('What sets this window apart');
    const zoomBar = page.getByRole('navigation', { name: 'Zoom' });
    await expect(zoomBar).toContainText(/comparing \d\d:\d\d–\d\d:\d\d with the rest/);
    await panel.fits('comparing a window');
    await zoomBar.getByRole('button', { name: 'Stop comparing' }).click();
    const stopped = await answer(panel, withContrast as unknown as typeof withGaps);
    expect(stopped.focus).toBeUndefined();
    await expect(zoomBar).toBeHidden();
    await expect(section.getByRole('heading')).toHaveText('What sets errors apart');
    // A row shows its logs.
    await section.locator('.bar-row').first().click();
    await expect(page.getByRole('tab', { name: 'Logs' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#searchChips')).toContainText('region:"eu-west-1"');
  });

  test('a series added with + Series is charted, kept after a reload, in the crosshair, and removed', async ({
    openPanel,
  }) => {
    const panel = await openPanel();
    const { page } = panel;
    await page.getByRole('tab', { name: 'Analyze' }).click();
    await answer(panel, analysis as typeof withGaps);
    const content = page.locator('#analysisContent');
    // The form opens right under the volume chart, even with its section collapsed, in view and ready to type in.
    await content.getByRole('button', { name: '+ Series' }).click();
    const query = content.getByRole('textbox', { name: 'Search to chart, such as cache miss' });
    await expect(query).toBeFocused();
    await expect(query).toBeInViewport();
    await expect(
      content.locator('[data-section="volume"] + [data-section="series"]'),
      'right under Volume',
    ).toBeVisible();
    // Collapsing the section and opening the form again keeps what was typed.
    await query.fill('cache mis');
    await content.getByRole('button', { name: 'Series', exact: true }).click();
    await expect(query).toBeHidden();
    await content.getByRole('button', { name: '+ Series' }).click();
    await expect(query).toBeFocused();
    await expect(query).toHaveValue('cache mis');
    await query.fill('cache miss');
    await content.getByRole('button', { name: 'Add', exact: true }).click();
    /** Answers the latest request with a spike at bucket 10 for each series it asks for. */
    const chart = async () => {
      const requests = (await panel.posted()).filter((posted) => posted.type === 'analysis');
      const asked = requests.at(-1)!;
      const series = ((asked.series ?? []) as { id: string }[]).map(({ id }) => ({
        id,
        buckets: Array.from({ length: 24 }, (_, bucket) => (bucket === 10 ? 40 : 2)),
        anomalous: Array.from({ length: 24 }, (_, bucket) => bucket === 10),
      }));
      await panel.post({ ...analysis, requestId: asked.requestId, analysis: { ...analysis.analysis, series } });
      return asked;
    };
    const asked = await chart();
    expect(asked.series).toEqual([{ id: expect.any(String), query: 'cache miss', measure: 'count' }]);
    const section = content.locator('[data-section="series"]');
    await expect(section.locator('.series-chart')).toBeVisible();
    await expect(section).toContainText('up to 40');
    await expect(content.locator('.jump-chip[data-jump="series"]')).toHaveText('Series 1');
    await panel.fits('a series charted');
    // The crosshair over the volume chart lists the series' value at the same time.
    const volume = content.locator('.volume-chart');
    await volume.scrollIntoViewIfNeeded();
    const box = (await volume.boundingBox())!;
    await page.mouse.move(box.x + box.width * (10.5 / 24), box.y + box.height / 2);
    await expect(content.locator('.chart-tooltip')).toContainText('cache miss40');
    // Kept in the panel's state: a reload asks for it again at once.
    await page.reload();
    await chart();
    await expect(section.locator('.series-chart')).toBeVisible();
    await section.getByRole('button', { name: 'Remove' }).click();
    await expect(section).toHaveCount(0);
    const removed = (await panel.posted()).filter((posted) => posted.type === 'analysis').at(-1)!;
    expect(removed.series).toBeUndefined();
    // Chart over time, beside a pattern, adds a series for its search.
    const pattern = content.locator('[data-section="patterns"] .group-item').first();
    await pattern.scrollIntoViewIfNeeded();
    await pattern.hover();
    await pattern.getByRole('button', { name: 'Chart over time' }).click();
    const charted = await chart();
    expect(charted.series).toEqual([{ id: expect.any(String), query: 'message:"responded in"', measure: 'count' }]);
    await expect(section).toBeInViewport();
    // The section's header, focused, lands below the sticky bar of chips rather than under it.
    const toggle = section.locator('[data-toggle="series"]');
    await expect(toggle).toBeFocused();
    const nav = (await content.locator('.analysis-nav').boundingBox())!;
    expect((await toggle.boundingBox())!.y).toBeGreaterThanOrEqual(nav.y + nav.height);
  });

  test('Chart over time in the search box opens Analyze with the search as a series', async ({ openPanel }) => {
    const panel = await openPanel();
    const { page } = panel;
    const chart = page.locator('#searchChart');
    await expect(chart, 'nothing to chart without a search').toBeHidden();
    const search = page.getByRole('combobox', { name: 'Add a filter' });
    await search.fill('level:error');
    await search.press('Enter');
    await chart.click();
    await expect(page.getByRole('tab', { name: 'Analyze' })).toHaveAttribute('aria-selected', 'true');
    const asked = (await panel.posted()).filter((posted) => posted.type === 'analysis');
    expect(asked, 'one request, not one for the tab and one for the series').toHaveLength(1);
    expect(asked[0].series).toEqual([{ id: expect.any(String), query: 'level:error', measure: 'count' }]);
    // Charted already, it is not added twice; Analyze opens again with it.
    await page.getByRole('tab', { name: 'Logs' }).click();
    await chart.click();
    const again = (await panel.posted()).filter((posted) => posted.type === 'analysis').at(-1)!;
    expect(again.series).toHaveLength(1);
  });
});
