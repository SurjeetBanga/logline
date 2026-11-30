import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Contrast } from '../../core/log-analysis';
import { viewer, type Element } from '../../test/webview-harness';

const from = Date.parse('2026-10-04T12:00:00Z');
const minute = 60000;
const errors: Contrast = {
  focus: 'errors',
  focusCount: 20,
  items: [
    {
      field: 'region',
      label: 'region',
      value: 'eu-west',
      focusShare: 0.9,
      restShare: 0.18,
      lift: 5,
      query: 'region:"eu-west"',
    },
    {
      field: 'serverId',
      label: 'Source',
      value: 'worker',
      valueLabel: 'Worker',
      focusShare: 0.6,
      restShare: 0,
      lift: 60,
      query: 'serverId:"worker"',
    },
    { field: 'a b', label: 'a b', value: 'x', focusShare: 0.4, restShare: 0.1, lift: 4 },
  ],
};
const analysis = (contrast?: Contrast) => ({
  rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: false })),
  errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: bucket === 2 ? 4 : 0, anomalous: false })),
  latency: [],
  statusCodes: [],
  patterns: [],
  errorGroups: [],
  range: { from, to: from + 4 * minute },
  summary: { events: 40, errors: 4, sources: 1, outside: 0 },
  ...(contrast ? { contrast } : {}),
});

function open(contrast: Contrast | undefined = errors) {
  const view = viewer({ server: '', query: '', levels: undefined });
  view.get('analyze').listeners.get('click')!();
  const requests = () => view.messages.filter((message) => message.type === 'analysis');
  const answer = (value: Contrast | null = contrast) =>
    view.receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: analysis(value ?? undefined) });
  answer();
  const content = view.get('analysisContent');
  const section = () => content.querySelectorAll('.chart-section').find((item) => item.dataset.section === 'contrast');
  return { ...view, requests, answer, content, section };
}
const text = (element: Element): string => element.textContent + element.children.map(text).join('');

test('what sets errors apart lists each value with its two shares and how much more common it is', () => {
  const { content, section, get, app } = open();
  const rows = section()!.querySelectorAll('.bar-row');
  assert.deepEqual(
    rows.map((row) => [row.children[0].textContent, row.children[2].textContent]),
    [
      ['region = eu-west', '5× more common'],
      ['Source = Worker', 'only in errors'],
      ['a b = x', '4× more common'],
    ],
  );
  assert.match(text(section()!), /What sets errors apart/);
  const fills = rows[0].children[1].children;
  assert.deepEqual(
    fills.map((fill) => [fill.className, fill.style.width]),
    [
      ['bar-fill tone-error', '90%'],
      ['bar-fill', '18%'],
    ],
  );
  assert.equal(rows[0].title, 'region = eu-west: 90% of errors, 18% of other logs. Click to show these events.');
  assert.equal(rows[0].dataset.term, 'region:"eu-west"');
  assert.equal(rows[1].dataset.source, 'worker', 'a source is chosen as the source picker would');
  assert.equal(rows[2].className, 'bar-row static', 'a field a search cannot name does not drill');
  // It follows the error groups, and the jump bar has a chip to it.
  const order = content.querySelectorAll('.chart-section').map((child) => child.dataset.section);
  assert.equal(order.indexOf('contrast'), order.indexOf('errors') + 1);
  assert.ok(content.querySelectorAll('.jump-chip').some((chip) => chip.dataset.jump === 'contrast'));
  get('analysisContent').listeners.get('click')!({ target: rows[0] });
  assert.equal(get('search').value, 'region:"eu-west"', 'a row shows its logs');
  assert.equal(app.views.active(), 'logs');
});

test('the section copies as a table, and is left out when nothing sets the errors apart', async () => {
  const { section, content, clipboard, answer } = open();
  section()!.querySelectorAll('.menu-button')[0].listeners.get('click')!();
  section()!
    .querySelectorAll('.menu-item')
    .find((item) => item.dataset.copy === 'contrast|csv')!
    .listeners.get('click')!();
  await Promise.resolve();
  assert.deepEqual(clipboard.at(-1)!.split('\n'), [
    'Field,Value,Share of errors,Share of other logs,Lift',
    'region,eu-west,90%,18%,5',
    'Source,Worker,60%,0%,60',
    'a b,x,40%,10%,4',
  ]);
  answer(null);
  assert.equal(section(), undefined);
  assert.ok(!content.querySelectorAll('.jump-chip').some((chip) => chip.dataset.jump === 'contrast'));
});

test('Compare window contrasts a dragged window with the rest, until it is stopped or the zoom changes', () => {
  const { content, requests, answer, section, get } = open();
  const bar = get('analysisZoom');
  const [trail, back, reset, stop] = bar.children;
  const drag = () => {
    const svg = content.querySelectorAll('.volume-chart')[0];
    svg.listeners.get('pointerdown')!({ button: 0, clientX: 0 });
    svg.listeners.get('pointermove')!({ clientX: 40 });
    svg.listeners.get('pointerup')!({ clientX: 40 });
    return content.querySelectorAll('.volume-selection-bar')[0];
  };
  drag()
    .children.find((child) => child.textContent === 'Compare window')!
    .listeners.get('click')!();
  assert.deepEqual(requests().at(-1)!.focus, { from, to: from + 2 * minute });
  assert.equal(requests().at(-1)!.from, undefined, 'the whole range is still analyzed');
  assert.equal(bar.hidden, false);
  assert.match(trail.textContent, /^All · comparing \S+–\S+ with the rest$/);
  assert.deepEqual([back.hidden, reset.hidden, stop.hidden], [true, true, false]);
  answer({ ...errors, focus: 'window' });
  assert.match(text(section()!), /What sets this window apart/);
  assert.equal(section()!.querySelectorAll('.bar-fill')[0].className, 'bar-fill tone-warn');
  assert.equal(section()!.querySelectorAll('.bar-count')[1].textContent, 'only in window');
  stop.listeners.get('click')!();
  assert.equal(requests().at(-1)!.focus, undefined);
  assert.equal(bar.hidden, true);
  const asked = requests().length;
  stop.listeners.get('click')!();
  assert.equal(requests().length, asked, 'stopping twice asks nothing more');

  // Zooming ends it, and Escape stops it before going back.
  drag()
    .children.find((child) => child.textContent === 'Compare window')!
    .listeners.get('click')!();
  drag()
    .children.find((child) => child.textContent === 'Zoom')!
    .listeners.get('click')!();
  assert.equal(requests().at(-1)!.focus, undefined);
  assert.deepEqual([back.hidden, stop.hidden], [false, true]);
  answer();
  drag()
    .children.find((child) => child.textContent === 'Compare window')!
    .listeners.get('click')!();
  assert.ok(requests().at(-1)!.focus);
  const escape = () =>
    get('analysisView').listeners.get('keydown')!({ key: 'Escape', target: back, preventDefault() {} });
  escape();
  assert.equal(requests().at(-1)!.focus, undefined);
  assert.equal(requests().at(-1)!.from, from, 'still zoomed');
  escape();
  assert.equal(requests().at(-1)!.from, undefined);
  // Clear on a dragged window stops comparing too.
  answer();
  drag()
    .children.find((child) => child.textContent === 'Compare window')!
    .listeners.get('click')!();
  drag()
    .children.find((child) => child.textContent === 'Clear')!
    .listeners.get('click')!();
  assert.equal(requests().at(-1)!.focus, undefined);
});
