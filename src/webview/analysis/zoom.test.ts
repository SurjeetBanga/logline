import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clock, Element, railSnapshot, viewer } from '../../test/webview-harness';
import { elapsed } from './chart-parts';

const from = Date.parse('2026-10-04T12:00:00Z');
const minute = 60000;

/** An analysis of four one-minute buckets from `start`, with the gaps given. */
const analysis = (start = from, span = 4 * minute, gaps?: { from: number; to: number; durationMs: number }[]) => ({
  rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: bucket === 1 ? 0 : 10, anomalous: false })),
  errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: bucket === 2 ? 4 : 0, anomalous: false })),
  latency: [],
  statusCodes: [],
  patterns: [],
  errorGroups: [],
  range: { from: start, to: start + span },
  summary: { events: 30, errors: 4, sources: 1, outside: 0 },
  ...(gaps ? { gaps } : {}),
});

function analyzed(saved: Record<string, unknown> = {}) {
  const view = viewer({ server: '', query: '', levels: undefined, ...saved });
  view.get('analyze').listeners.get('click')!();
  const requests = () => view.messages.filter((message) => message.type === 'analysis');
  const answer = (result: Record<string, unknown> = analysis()) =>
    view.receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: result });
  answer();
  const content = view.get('analysisContent');
  const bar = view.get('analysisZoom');
  const [trail, back, reset] = bar.children;
  const text = (element: Element): string => element.textContent + element.children.map(text).join(' ');
  return { ...view, requests, answer, content, bar, trail, back, reset, text };
}

test('durations read as people say them', () => {
  assert.equal(elapsed(850), '850 ms');
  assert.equal(elapsed(42_000), '42s');
  assert.equal(elapsed(5 * minute), '5m');
  assert.equal(elapsed(5 * minute + 12_000), '5m 12s');
  assert.equal(elapsed(125 * minute), '2h 5m');
  assert.equal(elapsed(3 * 60 * minute), '3h');
});

test('a window dragged out says how long it is, and Zoom analyzes only it, with a breadcrumb back out', () => {
  const { content, requests, answer, bar, trail, back, reset, dom, get } = analyzed();
  assert.equal(bar.hidden, true, 'the breadcrumb shows only while zoomed');
  assert.equal(requests().at(-1)!.from, undefined);
  const svg = content.querySelectorAll('.volume-chart')[0];
  const selection = content.querySelectorAll('.volume-selection-bar')[0];
  // The test DOM's chart is 140 wide: four buckets of 35.
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 0 });
  svg.listeners.get('pointermove')!({ clientX: 40 });
  assert.equal(selection.hidden, false, 'its length shows while dragging');
  assert.match(selection.children[0].textContent, /selected · 2m · 10 logs$/);
  assert.equal(selection.children.length, 1, 'with no buttons until it is let go');
  svg.listeners.get('pointermove')!({ clientX: 110 });
  svg.listeners.get('pointerup')!({ clientX: 110 });
  assert.match(selection.children[0].textContent, /selected · 4m · 30 logs, 4 errors$/);
  const zoom = selection.children.find((child) => child.textContent === 'Zoom')!;
  assert.deepEqual(
    selection.children.slice(1).map((child) => child.textContent),
    ['Show in Logs', 'Zoom', 'Compare window', 'Clear'],
  );
  const asked = requests().length;
  zoom.listeners.get('click')!();
  assert.equal(requests().length, asked + 1);
  assert.equal(requests().at(-1)!.from, from);
  assert.equal(requests().at(-1)!.to, from + 4 * minute);
  assert.equal(get('analysisStatus').textContent, 'Loading analysis…');
  assert.equal(bar.hidden, false);
  assert.match(trail.textContent, /^All › \S+–\S+$/);
  assert.equal(dom.activeElement, back, 'Back takes focus, so Escape and Enter come out again');

  // A second level, inside the first.
  answer(analysis(from, 4 * minute));
  const inner = content.querySelectorAll('.volume-chart')[0];
  inner.listeners.get('pointerdown')!({ button: 0, clientX: 0 });
  inner.listeners.get('pointermove')!({ clientX: 40 });
  inner.listeners.get('pointerup')!({ clientX: 40 });
  content
    .querySelectorAll('.volume-selection-bar')[0]
    .children.find((child) => child.textContent === 'Zoom')!
    .listeners.get('click')!();
  assert.equal(requests().at(-1)!.to, from + 2 * minute);
  assert.equal(trail.textContent.split(' › ').length, 3);

  // Escape goes back a level, and a field or the crosshair keeps it for its own.
  const view = get('analysisView');
  const escape = (target: Element = back) => {
    let prevented = false;
    view.listeners.get('keydown')!({ key: 'Escape', target, preventDefault: () => (prevented = true) });
    return prevented;
  };
  const filter = Object.assign(new Element(), { tagName: 'INPUT' });
  assert.equal(escape(filter), false);
  assert.equal(requests().at(-1)!.to, from + 2 * minute);
  view.listeners.get('keydown')!({ key: 'Enter', target: back, preventDefault() {} });
  assert.equal(escape(), true);
  assert.equal(requests().at(-1)!.to, from + 4 * minute);
  assert.equal(trail.textContent.split(' › ').length, 2);
  // Back, by its button.
  back.listeners.get('click')!();
  assert.equal(requests().at(-1)!.from, undefined, 'all the logs again');
  assert.equal(bar.hidden, true);
  assert.equal(escape(), false, 'Escape with nothing to go back to is left alone');

  // Reset leaves every level at once.
  zoom.listeners.get('click')!();
  zoom.listeners.get('click')!();
  assert.equal(trail.textContent.split(' › ').length, 3);
  reset.listeners.get('click')!();
  assert.equal(bar.hidden, true);
  assert.equal(requests().at(-1)!.from, undefined);
});

test('leaving the last window by keyboard puts focus on the jump bar', () => {
  const { content, back, bar, dom } = analyzed();
  const svg = content.querySelectorAll('.volume-chart')[0];
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 0 });
  svg.listeners.get('pointermove')!({ clientX: 40 });
  svg.listeners.get('pointerup')!({ clientX: 40 });
  content
    .querySelectorAll('.volume-selection-bar')[0]
    .children.find((child) => child.textContent === 'Zoom')!
    .listeners.get('click')!();
  assert.equal(dom.activeElement, back);
  back.listeners.get('click')!();
  assert.equal(bar.hidden, true);
  assert.equal(dom.activeElement, content.querySelectorAll('.jump-chip')[0]);
});

test('a refresh as logs arrive keeps the zoomed window', () => {
  const { content, requests, answer, receive, runtime, timers } = analyzed();
  const time = clock(runtime, timers);
  const svg = content.querySelectorAll('.volume-chart')[0];
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 40 });
  svg.listeners.get('pointermove')!({ clientX: 110 });
  svg.listeners.get('pointerup')!({ clientX: 110 });
  content
    .querySelectorAll('.volume-selection-bar')[0]
    .children.find((child) => child.textContent === 'Zoom')!
    .listeners.get('click')!();
  answer(analysis(from + minute, 3 * minute));
  receive({ ...railSnapshot, newest: 100 });
  const asked = requests().length;
  assert.equal(
    time.fireNew(() => receive({ ...railSnapshot, newest: 101 })),
    1,
  );
  assert.equal(requests().length, asked + 1);
  assert.equal(requests().at(-1)!.requestId, requests().at(-2)!.requestId + 1);
  assert.equal(requests().at(-1)!.from, from + minute);
  assert.equal(requests().at(-1)!.to, from + 4 * minute);
});

test('gaps are hatched on the volume chart, named in its tooltip, and listed; one zooms in to it', () => {
  const gap = { from: from + 50_000, to: from + 2 * minute + 20_000, durationMs: 90_000 };
  const short = { from: from + 3 * minute, to: from + 3 * minute + 6000, durationMs: 6000 };
  const { content, answer, requests, text } = analyzed();
  assert.equal(content.querySelectorAll('.gap-band').length, 0, 'none without gaps');
  assert.equal(content.querySelectorAll('.gap-list').length, 0);
  answer(analysis(from, 4 * minute, [gap, short]));
  const bands = content.querySelectorAll('.gap-band');
  assert.equal(bands.length, 2);
  assert.equal(bands[0].style.left, `${(50_000 / (4 * minute)) * 100}%`);
  assert.equal(bands[0].style.width, `${(90_000 / (4 * minute)) * 100}%`);
  assert.equal(content.querySelectorAll('.chart-legend-swatch.swatch-gap').length, 1, 'the legend keys them');
  const svg = content.querySelectorAll('.volume-chart')[0];
  const tooltip = () => content.querySelectorAll('.chart-tooltip')[0];
  svg.listeners.get('pointermove')!({ clientX: 40 });
  assert.match(text(tooltip()), /No logs for 1m 30s/, 'a bucket in the gap names it');
  svg.listeners.get('pointermove')!({ clientX: 130 });
  assert.match(text(tooltip()), /No logs for 6s/);
  assert.doesNotMatch(text(tooltip()), /1m 30s/);
  const items = content.querySelectorAll('.gap-list')[0].children;
  assert.deepEqual(
    items.map((item) => item.textContent.replace(/ at .*/, '')),
    ['No logs for 1m 30s', 'No logs for 6s'],
  );
  assert.match(items[0].textContent, / at \d\d:\d\d:\d\d$/, 'at the second it began');
  items[0].listeners.get('click')!();
  assert.equal(requests().at(-1)!.from, gap.from - 9000, 'with a tenth of the gap on either side');
  assert.equal(requests().at(-1)!.to, gap.to + 9000);
  answer(analysis(from, 4 * minute, [gap, short]));
  content.querySelectorAll('.gap-list')[0].children[1].listeners.get('click')!();
  assert.equal(requests().at(-1)!.from, short.from - 1000, 'and at least a second');
  assert.equal(requests().at(-1)!.to, short.to + 1000);
});

test('a range of no length draws no gaps', () => {
  const { content, answer } = analyzed();
  answer(analysis(from, 0, [{ from, to: from, durationMs: 0 }]));
  assert.equal(content.querySelectorAll('.gap-band').length, 0);
});

test('a drag the browser cancels, or Clear, puts the window away', () => {
  const { content } = analyzed();
  const svg = content.querySelectorAll('.volume-chart')[0];
  const selection = content.querySelectorAll('.volume-selection-bar')[0];
  const outline = content.querySelectorAll('.volume-selection')[0];
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 0 });
  svg.listeners.get('pointermove')!({ clientX: 40 });
  assert.equal(selection.hidden, false);
  svg.listeners.get('pointercancel')!({});
  assert.equal(selection.hidden, true);
  assert.equal(outline.attributes.visibility, 'hidden');
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 0 });
  svg.listeners.get('pointermove')!({ clientX: 40 });
  svg.listeners.get('pointerup')!({ clientX: 40 });
  selection.children.find((child) => child.textContent === 'Clear')!.listeners.get('click')!();
  assert.equal(selection.hidden, true);
  assert.equal(outline.attributes.visibility, 'hidden');
});
