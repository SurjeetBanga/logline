import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SeriesResult } from '../../core/log-analysis';
import { viewer, type Element } from '../../test/webview-harness';
import { seriesName } from './series';

const from = Date.parse('2026-10-04T12:00:00Z');
const minute = 60000;
const analysis = (series?: SeriesResult[]) => ({
  rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: false })),
  errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 0, anomalous: false })),
  latency: [],
  statusCodes: [{ code: '500', count: 2 }],
  patterns: [
    {
      key: 'k',
      message: 'cache miss 1',
      pattern: 'cache miss *',
      level: 'info',
      count: 2,
      sampleIds: [],
      trend: [],
      query: 'message:"cache miss"',
    },
  ],
  errorGroups: [],
  topValues: [
    { field: 'region', label: 'region', total: 10, values: [{ value: 'eu', count: 6 }] },
    { field: 'queue.depth', label: 'queue.depth', total: 10, values: [{ value: '4', count: 6 }] },
  ],
  range: { from, to: from + 4 * minute },
  summary: { events: 40, errors: 0, sources: 1, outside: 0 },
  ...(series ? { series } : {}),
});

function open(saved: Record<string, unknown> = {}) {
  const view = viewer({ server: '', query: 'level:error', levels: undefined, ...saved });
  view.get('analyze').listeners.get('click')!();
  const requests = () => view.messages.filter((message) => message.type === 'analysis');
  const answer = (series?: SeriesResult[]) =>
    view.receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: analysis(series) });
  answer();
  const content = view.get('analysisContent');
  const all = (element: Element): Element[] => [element, ...element.children.flatMap(all)];
  const find = (key: string) => all(content).find((element) => element.dataset.series === key);
  const section = () => content.querySelectorAll('.chart-section').find((item) => item.dataset.section === 'series');
  return { ...view, requests, answer, content, all, find, section };
}
const text = (element: Element): string => element.textContent + element.children.map(text).join('');

test('a series is named by its search, or by its measure of a field', () => {
  assert.equal(seriesName({ id: 'a', query: 'cache miss', measure: 'count' }), 'cache miss');
  assert.equal(seriesName({ id: 'a', field: 'durationMs', measure: 'p95' }), 'p95(durationMs)');
  assert.equal(seriesName({ id: 'a', query: 'path:/a', field: 'ms', measure: 'max' }), 'max(ms) · path:/a');
  assert.equal(seriesName({ id: 'a', measure: 'count' }), 'All logs');
});

test('+ Series opens a form from the current search; Add charts it, saves it, and asks for it', () => {
  const { find, section, requests, savedStates, answer, content, all } = open();
  assert.equal(section(), undefined, 'no series, no section');
  find('new')!.listeners.get('click')!();
  const input = all(content).find((element) => element.dataset.filter === 'series')!;
  assert.equal(input.value, 'level:error', 'the form starts from the current search');
  const select = find('measure')!;
  assert.deepEqual(
    select.children.map((option) => option.value),
    [
      'count',
      'avg:durationMs',
      'p95:durationMs',
      'max:durationMs',
      'avg:queue.depth',
      'p95:queue.depth',
      'max:queue.depth',
    ],
    'only fields whose values are numbers can be measured',
  );
  // What is typed outlasts the redraw as logs arrive.
  input.value = 'retry';
  input.listeners.get('input')!();
  answer();
  assert.equal(all(content).find((element) => element.dataset.filter === 'series')!.value, 'retry');
  find('save')!.listeners.get('click')!();
  const sent = requests().at(-1)!.series;
  assert.equal(sent.length, 1);
  assert.deepEqual({ ...sent[0], id: undefined }, { id: undefined, query: 'retry', measure: 'count' });
  assert.deepEqual(savedStates.at(-1)!.series, sent);
  assert.match(text(section()!), /retry/);
  assert.match(text(section()!), /Loading…/, 'the chart waits for its answer');
  answer([{ id: sent[0].id, buckets: [1, 2, 9, 0], anomalous: [false, false, true, false] }]);
  assert.equal(content.querySelectorAll('.series-chart').length, 1);
  assert.match(text(section()!), /up to 9/);
  assert.equal(content.querySelectorAll('.latency-point.anomalous').length, 1, 'a spike is marked as on volume');
  assert.ok(
    content.querySelectorAll('.jump-chip').some((chip) => chip.textContent === 'Series 1'),
    'the jump bar has a chip for the series',
  );
});

test('a numeric field is charted by its measure, with its empty buckets left out of the line', () => {
  const { find, requests, answer, content, all } = open();
  find('new')!.listeners.get('click')!();
  const input = all(content).find((element) => element.dataset.filter === 'series')!;
  input.value = '';
  input.listeners.get('input')!();
  const select = find('measure')!;
  select.value = 'p95:queue.depth';
  select.listeners.get('change')!();
  find('save')!.listeners.get('click')!();
  const [sent] = requests().at(-1)!.series;
  assert.equal(sent.field, 'queue.depth');
  assert.equal(sent.measure, 'p95');
  assert.equal(sent.query, undefined);
  answer([{ id: sent.id, buckets: [3, 0, 5, 4], counts: [1, 0, 2, 1], anomalous: [false, false, false, false] }]);
  const path = content.querySelectorAll('.latency-line')[0];
  assert.equal((path.getAttribute('d') ?? '').split('M').length - 1, 2, 'the line breaks at the empty bucket');
  assert.equal(content.querySelectorAll('.latency-point').length, 3);
});

test('a saved series is sent with every analysis, and Edit and Remove change it', () => {
  const series = [{ id: 'a', query: 'cache miss', measure: 'count' }];
  const { find, requests, answer, savedStates, content, all, section } = open({ series });
  assert.deepEqual(requests().at(-1)!.series, series, 'a series saved in the panel is asked for at once');
  answer([{ id: 'a', buckets: [1, 1, 1, 1], anomalous: [false, false, false, false] }]);
  find('edit|a')!.listeners.get('click')!();
  const input = all(content).find((element) => element.dataset.filter === 'series')!;
  assert.equal(input.value, 'cache miss');
  input.value = 'cache hit';
  input.listeners.get('input')!();
  input.listeners.get('keydown')!({ key: 'Enter' });
  assert.deepEqual(requests().at(-1)!.series, [{ id: 'a', query: 'cache hit', measure: 'count' }]);
  find('remove|a')!.listeners.get('click')!();
  assert.equal(requests().at(-1)!.series, undefined);
  assert.equal(savedStates.at(-1)!.series, undefined);
  assert.equal(section(), undefined);
});

test('an invalid search says why instead of a chart, and Cancel closes the form', () => {
  const { find, answer, content, section } = open({ series: [{ id: 'a', query: '/(/', measure: 'count' }] });
  answer([{ id: 'a', buckets: [0, 0, 0, 0], anomalous: [false, false, false, false], error: 'Invalid pattern' }]);
  assert.match(text(section()!), /Invalid pattern/);
  assert.equal(content.querySelectorAll('.series-chart').length, 0);
  find('new')!.listeners.get('click')!();
  assert.ok(find('cancel'));
  find('cancel')!.listeners.get('click')!();
  assert.equal(find('cancel'), undefined);
});

test('Chart over time beside a row adds a series for its search, once, and up to six', () => {
  const { content, requests, all, find } = open();
  const chartButtons = () => all(content).filter((element) => element.dataset.chart !== undefined);
  assert.deepEqual(
    chartButtons().map((button) => button.dataset.chart),
    ['status:500', 'region:"eu"', 'queue.depth:"4"', 'message:"cache miss"'],
  );
  const click = (target: Element) => content.listeners.get('click')!({ target });
  click(chartButtons()[3]);
  assert.deepEqual(
    requests()
      .at(-1)!
      .series.map((spec: { query: string }) => spec.query),
    ['message:"cache miss"'],
  );
  click(chartButtons()[3]);
  assert.equal(requests().at(-1)!.series.length, 1, 'the same search is charted once');
  for (let i = 0; i < 5; i++) {
    find('new')!.listeners.get('click')!();
    const input = all(content).find((element) => element.dataset.filter === 'series')!;
    input.value = `term${i}`;
    input.listeners.get('input')!();
    find('save')!.listeners.get('click')!();
  }
  assert.equal(requests().at(-1)!.series.length, 6);
  click(chartButtons()[0]);
  assert.equal(find('save')!.disabled, true, 'a seventh waits for one to be removed');
  assert.match(find('save')!.title, /Up to 6/);
});
