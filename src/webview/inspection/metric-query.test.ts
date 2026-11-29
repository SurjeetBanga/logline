import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggested, viewer, railSnapshot } from '../../test/webview-harness';

test('a metric query is charted, and a window dragged across it shows the logs from then', () => {
  const { get, app, receive, messages, timers } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'prod',
    sourceId: 'conn:prod',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    watching: [],
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Ready',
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
      servers: [{ id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      ...extra,
    });
  snapshot({});
  assert.equal(get('metricQuery').hidden, true);
  assert.equal(get('metrics').hidden, true, 'no Metrics tab without metrics or a connection');
  snapshot({ connections: [connection] });
  assert.equal(get('metrics').hidden, false, 'a connection can be queried for metrics');
  assert.equal(get('metricQuery').hidden, false);
  assert.equal(get('metricConnection').value, 'prod');
  assert.match((get('metricInput') as unknown as { placeholder: string }).placeholder, /^avg:/);
  // Metric names are suggested while the first word is typed, after an aggregation too.
  const metric = get('metricInput');
  const names = get('metricSuggestions');
  metric.focus();
  metric.value = 'avg:trace';
  metric.listeners.get('input')!();
  [...timers.values()].at(-1)!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'metricNames', connectionId: 'prod', search: 'trace' });
  receive({
    type: 'metricNames',
    connectionId: 'prod',
    search: 'trace',
    names: ['trace.http.request.duration', 'trace.http.request.hits'],
  });
  assert.deepEqual(suggested(names), ['trace.http.request.duration', 'trace.http.request.hits']);
  // Typing narrows them; Enter on a highlighted name picks it, keeping the aggregation, and runs nothing.
  metric.value = 'avg:trace.http.request.h';
  metric.listeners.get('input')!();
  assert.deepEqual(suggested(names), ['trace.http.request.hits']);
  const sent = messages.length;
  metric.listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  metric.listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  assert.equal(metric.value, 'avg:trace.http.request.hits');
  assert.equal(names.hidden, true);
  assert.equal(
    messages.slice(sent).some((message) => message.type === 'metricQuery'),
    false,
  );
  metric.value = 'avg:trace.http.request.hits{*}';
  metric.listeners.get('input')!();
  assert.equal(names.hidden, true, 'no names once the first word is done');
  get('metricInput').value = 'avg:trace.http.request.duration{*} by {env}';
  get('metricInput').listeners.get('input')!();
  get('metricRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'metricQuery',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    range: '1h',
  });
  assert.equal(get('metricQueryStatus').textContent, 'Querying…');
  const fromMs = Date.parse('2026-10-23T09:00:00Z');
  const toMs = fromMs + 3600000;
  receive({
    type: 'metricQuery',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    range: '1h',
    result: {
      series: [
        {
          name: 'trace.http.request.duration',
          scope: 'env:prod',
          unit: 'ms',
          points: [
            [fromMs, 100],
            [fromMs + 720000, 880],
            [toMs, 120],
          ],
        },
        {
          name: 'trace.http.request.duration',
          scope: 'env:staging',
          unit: 'ms',
          points: [
            [fromMs, 90],
            [toMs, 95],
          ],
        },
      ],
      statement: 'avg:trace.http.request.duration{*} by {env}',
      elapsedMs: 29,
      fromMs,
      toMs,
    },
  });
  assert.match(get('metricQueryStatus').textContent, /^2 series · 5 points · 29 ms\./);
  const chart = get('metricChart');
  assert.equal(chart.hidden, false);
  const [svg, tooltip, legend] = chart.children;
  const lines = svg.children.filter((child) => (child.attributes.class ?? '').startsWith('metric-line'));
  assert.equal(lines.length, 2);
  // The axis reaches above the highest point, so a spike stays inside the chart.
  const grid = svg.children.filter((child) => child.attributes.class === 'metric-grid');
  const top = Math.min(...grid.map((line) => Number(line.attributes.y1)));
  const highest = Math.min(
    ...lines.flatMap((line) =>
      String(line.attributes.points)
        .split(' ')
        .map((point) => Number(point.split(',')[1])),
    ),
  );
  assert.ok(highest >= top, `the spike at y=${highest} is inside the axis that ends at y=${top}`);
  const times = svg.children.filter((child) => child.attributes.class === 'metric-axis' && /:/.test(child.textContent));
  assert.ok(times.length && times.every((label) => !/\./.test(label.textContent)), 'axis times leave out milliseconds');
  assert.deepEqual(
    legend.children.map((item) => item.children[1].textContent),
    ['env:prod · 120 ms', 'env:staging · 95 ms'],
  );
  // Hovering shows each series' value at that time.
  svg.listeners.get('pointermove')!({ clientX: 70 });
  assert.equal(tooltip.hidden, false);
  assert.match(tooltip.textContent, /env:prod: /);
  // Dragging selects a window, and the chart keeps the pointer so a release past its edge ends the drag.
  const captured: number[] = [];
  Object.assign(svg, { setPointerCapture: (id: number) => captured.push(id) });
  svg.listeners.get('pointerdown')!({ clientX: 20, pointerId: 7 });
  assert.deepEqual(captured, [7]);
  svg.listeners.get('pointermove')!({ clientX: 60 });
  svg.listeners.get('pointerup')!({ clientX: 60 });
  assert.equal(get('metricSelection').hidden, false);
  assert.equal(get('metricShowLogs').textContent, 'Show logs from Datadog · prod');
  get('metricShowLogs').listeners.get('click')!();
  const fetch = plain(messages.at(-1));
  assert.equal(fetch.type, 'connectionFetch');
  assert.equal(fetch.connectionId, 'prod');
  assert.ok(fetch.fromMs >= fromMs && fetch.toMs <= toMs && fetch.fromMs < fetch.toMs);
  get('metricShowLocal').listeners.get('click')!();
  assert.equal(app.views.active(), 'logs');
  assert.match(
    app.search.query(),
    /^timestamp:\[2026-10-23T09:\d\d:\d\d\.\d{3}Z to 2026-10-23T\d\d:\d\d:\d\d\.\d{3}Z\]$/,
  );
  // A click without a drag clears the selection.
  svg.listeners.get('pointerdown')!({ clientX: 30 });
  svg.listeners.get('pointerup')!({ clientX: 30 });
  assert.equal(get('metricSelection').hidden, true);
  // Watch keeps reading the query into the Metrics list.
  get('metricWatch').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'metricWatch',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    enabled: true,
  });
  snapshot({ connections: [{ ...connection, watching: ['avg:trace.http.request.duration{*} by {env}'] }] });
  assert.equal(get('metricWatch').textContent, 'Stop watching');
  receive({
    type: 'metricQuery',
    connectionId: 'prod',
    query: 'avg:trace.http.request.duration{*} by {env}',
    range: '1h',
    error: 'boom',
  });
  assert.equal(get('metricQueryStatus').textContent, 'Could not query: boom');
  assert.equal(chart.hidden, true);
});

test('choosing a connection in the Metrics rail updates the query bar for it', () => {
  const { get, receive } = viewer({ server: '' });
  const connection = { mapped: true, watching: [], tailing: false };
  receive({
    ...railSnapshot,
    connections: [
      { ...connection, id: 'prod', sourceId: 'conn:prod', label: 'Datadog', type: 'datadog', sql: false },
      { ...connection, id: 'app', sourceId: 'conn:app', label: 'SQLite', type: 'sqlite', sql: true },
    ],
  });
  get('metrics').listeners.get('click')!();
  receive({ type: 'metrics', metrics: [] });
  const placeholder = () => (get('metricInput') as unknown as { placeholder: string }).placeholder;
  assert.match(placeholder(), /^avg:/);
  get('tabRailList')
    .querySelectorAll('.rail-select')
    .find((row) => row.dataset.railKey === 'connection:app')!
    .listeners.get('click')!({});
  assert.equal(get('metricConnection').value, 'app');
  assert.match(placeholder(), /^SELECT/);
});
