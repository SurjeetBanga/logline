import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer, railSnapshot } from '../../test/webview-harness';

test('the Metrics tab appears once metrics arrive and lists series with their latest values', () => {
  const { get, app, receive, messages, timers } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Running',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      ...extra,
    });
  snapshot({});
  assert.equal(get('metrics').hidden, true, 'no tab before any metric arrives');
  snapshot({ metrics: { series: 2, revision: 5 } });
  assert.equal(get('metrics').hidden, false);
  assert.match(get('metrics').title, /2/);
  get('metrics').listeners.get('click')!();
  assert.equal(get('metricsView').hidden, false);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'metrics' });
  const series = (extra: Record<string, unknown>) => ({
    key: String(extra.name),
    kind: 'gauge',
    measure: 'value',
    service: 'api',
    attributes: [],
    timeMs: 0,
    points: [
      { timeMs: 0, value: 1 },
      { timeMs: 5000, value: 3 },
    ],
    ...extra,
  });
  receive({
    type: 'metrics',
    metrics: [
      series({
        name: 'http.server.duration',
        kind: 'histogram',
        measure: 'p95',
        unit: 's',
        latest: 0.18,
        attributes: [['http.route', '/orders']],
      }),
      series({
        name: 'orders.placed',
        kind: 'sum',
        measure: 'rate',
        unit: '{order}',
        latest: 2.5,
        total: 120,
        service: 'checkout',
      }),
    ],
  });
  assert.match(get('metricsStatus').textContent, /2 series from 2 services/);
  const cards = () => get('metricsCards').children.map((item) => item.children[0]);
  const latest = (card: Element) => card.querySelector('.metric-latest')!.textContent;
  assert.deepEqual(cards().map(latest), ['p95 180 ms', 'rate 2.5 order/s']);
  receive({
    type: 'metrics',
    metrics: [series({ name: 'coarse', kind: 'histogram', measure: 'p95', unit: 's', latest: 0.9, bound: true })],
  });
  assert.equal(latest(cards()[0]), 'p95 ≤ 900 ms');
  assert.match(cards()[0].title, /buckets are too wide/);
  receive({
    type: 'metrics',
    metrics: [
      series({
        name: 'http.server.duration',
        kind: 'histogram',
        measure: 'p95',
        unit: 's',
        latest: 0.18,
        attributes: [['http.route', '/orders']],
      }),
      series({
        name: 'orders.placed',
        kind: 'sum',
        measure: 'rate',
        unit: '{order}',
        latest: 2.5,
        total: 120,
        service: 'checkout',
      }),
    ],
  });
  assert.equal(cards()[0].querySelector('.metric-attributes')!.textContent, 'http.route=/orders');
  assert.match(cards()[1].title, /Total 120 order/);
  // The rail filters by service; a card opens its series' chart above the rest.
  const railButton = (key: string) =>
    get('tabRailList')
      .children.map((child) => child.children[0])
      .find((button) => button?.dataset.railKey === key)!;
  assert.equal(get('tabRailTitle').textContent, 'Metrics from');
  railButton('service:checkout').listeners.get('click')!();
  assert.equal(cards().length, 1);
  railButton('all').listeners.get('click')!();
  assert.equal(cards().length, 2);
  cards()[0].listeners.get('click')!();
  assert.equal(get('metricDetail').hidden, false);
  assert.equal(get('metricDetail').querySelector('.metric-detail-value')!.textContent, 'p95 180 ms');
  cards()[0].listeners.get('click')!();
  assert.equal(get('metricDetail').hidden, true);
  get('metricsFilter').value = 'checkout';
  get('metricsFilter').listeners.get('input')!();
  assert.equal(cards().length, 1);
  assert.match(get('metricsStatus').textContent, /1 match/);
  const before = messages.length;
  const refreshes = () => messages.slice(before).filter((message) => message.type === 'metrics').length;
  const pending = new Set(timers.keys());
  snapshot({ metrics: { series: 2, revision: 6 } });
  snapshot({ metrics: { series: 2, revision: 7 } });
  assert.equal(refreshes(), 0, 'new points do not reload the list at once');
  const scheduled = [...timers].filter(([id]) => !pending.has(id));
  assert.equal(scheduled.length, 1, 'one refresh is scheduled for both');
  for (const [id, callback] of scheduled) {
    timers.delete(id);
    callback();
  }
  assert.equal(refreshes(), 1, 'an open list refreshes once per export interval, however many points arrived');
  snapshot({});
  assert.equal(get('metrics').hidden, false, 'a shown tab stays, to say how metrics arrive');
  assert.equal(app.views.active(), 'metrics');
  get('logsTab').listeners.get('click')!();
  snapshot({});
  assert.equal(get('metrics').hidden, true, 'and goes once another tab is shown');
});

test('an empty Metrics tab says so in a card, offering the receiver while it is stopped', () => {
  const { get, receive, messages } = viewer();
  get('showMetrics').listeners.get('click')!();
  receive({ type: 'metrics', metrics: [] });
  assert.equal(get('metricsStatus').textContent, 'No metrics yet');
  assert.match(get('metricsStatus').className, /announced/, 'the card says it; the line is for screen readers');
  assert.equal(get('metricsFilter').hidden, true, 'nothing to filter');
  const card = get('metricsEmpty').children[0];
  assert.equal(card.children[0].children[0].textContent, 'No metrics yet');
  const start = card.children[1].children[0];
  assert.equal(start.textContent, 'Receive OpenTelemetry');
  get('metricsEmpty').listeners.get('click')!({ target: start });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: true });
  receive({ type: 'metrics', metrics: [] });
  assert.equal(get('metricsEmpty').children[0], card, 'a refresh keeps the card, and focus on its button');
});

test('disposing the viewer stops a pending Metrics refresh', () => {
  const { get, app, receive, timers } = viewer();
  receive({ ...railSnapshot, generation: 2, metrics: { series: 1, revision: 1 } });
  get('metrics').listeners.get('click')!();
  receive({ type: 'metrics', metrics: [] });
  const earlier = new Set(timers.keys());
  receive({ ...railSnapshot, generation: 3, metrics: { series: 1, revision: 2 } });
  const refresh = [...timers.keys()].filter((id) => !earlier.has(id));
  assert.ok(refresh.length, 'a changed revision schedules a refresh');
  app.dispose();
  assert.deepEqual(
    refresh.filter((id) => timers.has(id)),
    [],
  );
});

test('a metric keeps its size when it rounds to a round number, and a tiny one its exponent', () => {
  const { get, receive } = viewer();
  receive({ ...railSnapshot, metrics: { series: 1, revision: 1 } });
  get('metrics').listeners.get('click')!();
  const series = (latest: number) => ({
    key: String(latest),
    name: 'value',
    service: 'api',
    attributes: [],
    kind: 'gauge',
    measure: 'value',
    points: [],
    latest,
  });
  const shown = [99.96, -99.97, 9.999, 2e-10, 3.2e-20, 1.2, 0.5, 0.00001, 42];
  receive({ type: 'metrics', metrics: shown.map(series) });
  assert.deepEqual(
    get('metricsCards')
      .querySelectorAll('.metric-latest')
      .map((value) => value.textContent),
    ['100', '-100', '10', '2e-10', '3.2e-20', '1.2', '0.5', '0.00001', '42'],
  );
});
