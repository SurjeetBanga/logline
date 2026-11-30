import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer, railSnapshot, clock } from '../../test/webview-harness';

test('analysis renders patterns, error groups and anomalies with trends', () => {
  const { get, receive } = viewer();
  receive({
    type: 'analysis',
    analysis: {
      rate: [
        { bucket: 0, count: 1, anomalous: false },
        { bucket: 1, count: 40, anomalous: true },
      ],
      errors: [{ bucket: 0, count: 0, anomalous: false }],
      latency: [{ bucket: 0, average: 10, p95: 12, count: 1, anomalous: false }],
      statusCodes: [],
      patterns: [
        {
          key: 'user <n> logged in',
          message: 'user 1 logged in',
          pattern: 'user * logged in',
          level: 'info',
          count: 3,
          sampleIds: [1],
          trend: [1, 2],
          isNew: true,
          query: 'message:"user" message:"logged in"',
        },
      ],
      errorGroups: [
        {
          key: 'paymenterror@/work/billing.ts:55',
          message: 'Failed to charge card',
          count: 2,
          sampleIds: [1],
          location: '/work/billing.ts:55',
          trend: [0, 2],
        },
      ],
      range: {},
      summary: { events: 41, errors: 2, sources: 1, outside: 0, latency: { p50: 10, p95: 12, p99: 12, count: 1 } },
    },
  });
  const content = get('analysisContent');
  assert.deepEqual(
    content.querySelectorAll('.tile-value').map((tile) => tile.textContent),
    ['41', '2', '12 ms', '1'],
  );
  const texts = content.querySelectorAll('.group-text').map((text) => text.textContent);
  assert.deepEqual(texts, ['Failed to charge card', 'user * logged in']);
  assert.match(content.querySelectorAll('.group-detail')[0].textContent, /\/work\/billing\.ts:55/);
  assert.equal(content.querySelectorAll('.new-pattern').length, 1);
  assert.equal(content.querySelectorAll('.sparkline-bar').length, 4);
  assert.equal(content.querySelectorAll('.anomalous').length, 1);
  assert.equal(content.querySelectorAll('.anomaly-marker').length, 1);
});

test('volume is stacked by level, and a window dragged across it is offered to Logs', () => {
  const { get, receive, app } = viewer();
  const from = Date.parse('2026-10-04T12:00:00Z');
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    analysis: {
      rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: false })),
      errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: bucket === 2 ? 4 : 0, anomalous: false })),
      warnings: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 3 })),
      latency: [],
      statusCodes: [],
      patterns: [],
      errorGroups: [],
      range: { from, to: from + 4 * 60000 },
      summary: { events: 40, errors: 4, sources: 1, outside: 0 },
    },
  });
  const content = get('analysisContent');
  assert.equal(content.querySelectorAll('.volume-bar-warn').length, 4);
  assert.equal(content.querySelectorAll('.volume-bar-error').length, 1);
  const svg = content.querySelectorAll('.volume-chart')[0];
  // The test DOM's chart is 140 wide: four buckets of 35.
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 40 });
  svg.listeners.get('pointermove')!({ clientX: 110 });
  svg.listeners.get('pointerup')!({ clientX: 110 });
  const bar = content.querySelectorAll('.volume-selection-bar')[0];
  assert.equal(bar.hidden, false);
  assert.match(bar.children[0].textContent, /selected · 3m · 30 logs, 4 errors$/);
  const showLogs = bar.children[1];
  assert.equal(
    showLogs.dataset.term,
    `timestamp:[${new Date(from + 60000).toISOString()} TO ${new Date(from + 4 * 60000).toISOString()}]`,
  );
  content.listeners.get('click')!({ target: showLogs });
  assert.match(app.search.query(), /timestamp:\[2026-10-04T12:01:00\.000Z TO 2026-10-04T12:04:00\.000Z\]/);
});

test('analysis rows, values and bars narrow the search to their logs', () => {
  const { get, receive, app } = viewer();
  const from = Date.parse('2026-10-04T12:00:00Z');
  const analyze = () => {
    get('analyze').listeners.get('click')!();
    receive({
      type: 'analysis',
      analysis: {
        rate: [
          { bucket: 0, count: 5, anomalous: false },
          { bucket: 1, count: 0, anomalous: false },
        ],
        errors: [],
        latency: [],
        statusCodes: [
          { code: '200', count: 8 },
          { code: '500', count: 2 },
        ],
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
          { field: 'serverId', label: 'Source', total: 10, values: [{ value: 'worker', label: 'Worker', count: 4 }] },
        ],
        range: { from, to: from + 60000 },
      },
    });
  };
  const click = (target: Element) => get('analysisContent').listeners.get('click')!({ target });
  analyze();
  const rows = get('analysisContent').querySelectorAll('.bar-row');
  assert.deepEqual(
    rows.map((row) => row.querySelector('.bar-label')!.textContent),
    ['200', '500', 'Worker'],
  );
  click(rows[1]);
  assert.equal(get('search').value, 'timeout status:500', 'added to the current search');
  assert.equal(app.views.active(), 'logs', 'the filtered logs come into view');
  assert.equal(get('analysisView').hidden, true);
  analyze();
  click(get('analysisContent').querySelectorAll('.volume-bar')[0]);
  assert.equal(
    get('search').value,
    'timeout status:500 timestamp:[2026-10-04T12:00:00.000Z TO 2026-10-04T12:00:30.000Z]',
  );
  assert.equal(
    get('analysisContent').querySelectorAll('.volume-bar')[1].dataset.term,
    undefined,
    'an empty bar has nothing to show',
  );
  analyze();
  click(get('analysisContent').querySelectorAll('.group-row')[0]);
  assert.match(get('search').value, / message:"cache miss"$/);
  analyze();
  click(get('analysisContent').querySelectorAll('.bar-row')[2]);
  assert.equal(app.state.selectedServer, 'worker', 'a source is selected exactly, not searched by substring');
});

const emptyAnalysis = {
  rate: [],
  errors: [],
  latency: [],
  statusCodes: [],
  patterns: [],
  errorGroups: [],
  range: {},
  summary: { events: 1, errors: 0, sources: 1, outside: 0 },
};

const analysisRequests = (messages: Record<string, any>[]) => messages.filter((message) => message.type === 'analysis');

test('Analyze shows only the answer to its latest request', () => {
  const { get, app, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  app.search.setQuery('status:500', true);
  const [first, second] = analysisRequests(messages).slice(-2);
  assert.equal(second.requestId, first.requestId + 1);
  assert.equal(second.query, 'status:500');
  receive({ type: 'analysis', requestId: first.requestId, analysis: emptyAnalysis });
  assert.equal(get('analysisStatus').textContent, 'Loading analysis…', 'the answer to the older filter is ignored');
  receive({ type: 'analysis', requestId: second.requestId, analysis: emptyAnalysis });
  assert.match(get('analysisStatus').textContent, /^Logs matching status:500/);
});

test('Analyze asks again as logs arrive, at most every five seconds, and only while it is shown', () => {
  const { get, app, receive, messages, runtime, timers } = viewer({ server: '', query: '', levels: undefined });
  const time = clock(runtime, timers);
  const snapshot = (newest: number) => () => receive({ ...railSnapshot, newest });
  get('analyze').listeners.get('click')!();
  const requests = () => analysisRequests(messages);
  const first = requests().at(-1)!;
  receive({ type: 'analysis', requestId: first.requestId, analysis: emptyAnalysis });
  const status = get('analysisStatus').textContent;
  assert.equal(time.fireNew(snapshot(100)), 0, 'the same logs, nothing to ask');
  assert.equal(requests().length, 1);

  assert.equal(time.fireNew(snapshot(101)), 1);
  assert.equal(time.delays.at(-1), 5000, 'asked for just now, so it waits the interval out');
  assert.equal(requests().length, 2);
  assert.equal(requests().at(-1)!.requestId, first.requestId + 1);
  assert.equal(get('analysisStatus').textContent, status, 'a background request leaves the status alone');

  // An answer still on its way is not interrupted; the next snapshot asks again, even with no newer logs.
  assert.equal(time.fireNew(snapshot(102)), 1);
  assert.equal(requests().length, 2);
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });
  assert.equal(time.fireNew(snapshot(102)), 1);
  assert.equal(requests().length, 3);

  // Once the interval has passed, it asks at once.
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });
  time.advance(6000);
  time.fireNew(snapshot(103));
  assert.equal(time.delays.at(-1), 0);
  assert.equal(requests().length, 4);
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });

  // Another view does not refresh Analyze, and leaving it cancels what was waiting.
  const count = requests().length;
  get('logsTab').listeners.get('click')!();
  assert.equal(time.fireNew(snapshot(104)), 0);
  get('analyze').listeners.get('click')!();
  receive({ type: 'analysis', requestId: requests().at(-1)!.requestId, analysis: emptyAnalysis });
  const waiting = requests().length;
  assert.equal(waiting, count + 1);
  time.advance(6000);
  const before = new Set(timers.keys());
  receive({ ...railSnapshot, newest: 105 });
  get('logsTab').listeners.get('click')!();
  for (const id of [...timers.keys()].filter((id) => !before.has(id))) timers.get(id)!();
  assert.equal(requests().length, waiting, 'a refresh that comes due after leaving Analyze asks nothing');
  assert.equal(app.views.active(), 'logs');
});

test('Analyze does not refresh while a time window is being chosen on its chart', () => {
  const { get, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  const from = Date.parse('2026-10-04T12:00:00Z');
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: false })),
      errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 0, anomalous: false })),
      warnings: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 1 })),
      range: { from, to: from + 4 * 60000 },
      summary: { events: 40, errors: 0, sources: 1, outside: 0 },
    },
  });
  const count = () => analysisRequests(messages).length;
  const svg = get('analysisContent').querySelectorAll('.volume-chart')[0];
  svg.listeners.get('pointerdown')!({ button: 0, clientX: 40 });
  time.advance(6000);
  time.fireNew(() => receive({ ...railSnapshot, newest: 101 }));
  assert.equal(count(), 1, 'a window being dragged is not redrawn under the pointer');
  svg.listeners.get('pointermove')!({ clientX: 110 });
  svg.listeners.get('pointerup')!({ clientX: 110 });
  time.fireNew(() => receive({ ...railSnapshot, newest: 102 }));
  assert.equal(count(), 1, 'nor is a window that is chosen');
});

test('a failed analysis says so, and neither a snapshot nor an old failure replaces that', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  const request = analysisRequests(messages).at(-1)!.requestId;
  receive({ ...railSnapshot });
  assert.equal(get('analysisStatus').textContent, 'Loading analysis…', 'a snapshot leaves the loading note');
  receive({ type: 'viewError', view: 'analysis', requestId: request - 1, message: 'old' });
  assert.equal(get('analysisStatus').textContent, 'Loading analysis…', 'a failure of an older request is ignored');
  receive({ type: 'viewError', view: 'analysis', requestId: request, message: 'out of memory' });
  assert.equal(get('analysisStatus').textContent, 'Could not analyze these logs: out of memory');
  receive({ ...railSnapshot, generation: 2 });
  assert.equal(get('analysisStatus').textContent, 'Could not analyze these logs: out of memory');
  receive({ type: 'analysis', requestId: request, analysis: emptyAnalysis });
  assert.match(get('analysisStatus').textContent, /^Logs matching timeout/, 'the next answer replaces the error');
});

const errorGroupsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    key: `g${index}`,
    message: `failure ${index}`,
    count: count - index,
    sampleIds: [],
    trend: [],
    query: `message:"failure ${index}"`,
  }));

test('Analyze lists Investigate beside an error group and hands its newest event and search to an agent', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      errorGroups: [
        { ...errorGroupsOf(1)[0], sampleIds: [4, 9] },
        { ...errorGroupsOf(2)[1], sampleIds: [] },
      ],
    },
  });
  const buttons = get('analysisContent').querySelectorAll('.group-investigate');
  assert.equal(buttons.length, 1, 'a group with no event to start from has nothing to investigate');
  assert.equal(buttons[0].textContent, 'Investigate');
  get('analysisContent').listeners.get('click')!({ target: buttons[0] });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'investigate',
    id: 9,
    from: 'analyze',
    query: 'message:"failure 0"',
  });
});

test('a status code that is not three digits is a plain row, not a button that does nothing', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      statusCodes: [
        { code: '404', count: 3 },
        { code: 'ERR', count: 2 },
      ],
    },
  });
  const [coded, other] = get('analysisContent').querySelectorAll('.bar-row');
  assert.equal(coded.className, 'bar-row');
  assert.equal(coded.dataset.term, 'status:404');
  assert.match(coded.title, /Click to show/);
  assert.equal(other.className, 'bar-row static');
  assert.equal(other.dataset.term, undefined);
  assert.doesNotMatch(other.title, /Click/);
});

test('Analyze lists 20 error groups at a time, and keeps how many it shows as it refreshes', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  const answer = (groups: number) =>
    receive({
      type: 'analysis',
      requestId: analysisRequests(messages).at(-1)!.requestId,
      analysis: { ...emptyAnalysis, errorGroups: errorGroupsOf(groups) },
    });
  const groupRows = () => get('analysisContent').querySelectorAll('.group-row');
  const footer = () => get('analysisContent').querySelectorAll('.show-more');
  answer(25);
  assert.equal(groupRows().length, 20);
  assert.deepEqual(
    footer().map((button) => button.textContent),
    ['Show 5 more · 5 left'],
  );
  assert.equal(footer()[0].dataset.term, undefined, 'it is not a way into the logs');
  assert.equal(footer()[0].dataset.source, undefined);
  const requests = analysisRequests(messages).length;
  footer()[0].listeners.get('click')!();
  assert.equal(groupRows().length, 25);
  assert.equal(analysisRequests(messages).length, requests, 'the rows were all loaded, so nothing is asked');
  assert.deepEqual(
    footer().map((button) => button.textContent),
    ['Show less'],
  );
  // A later answer keeps showing as many.
  answer(26);
  assert.equal(groupRows().length, 25);
  assert.deepEqual(
    footer().map((button) => button.textContent),
    ['Show 1 more · 1 left', 'Show less'],
  );
  // Once 20 or fewer remain, the choice is forgotten.
  answer(5);
  assert.equal(groupRows().length, 5);
  assert.equal(footer().length, 0);
  answer(30);
  assert.equal(groupRows().length, 20);
  assert.equal(footer()[0].textContent, 'Show 10 more · 10 left');
});

const patternsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    key: `p${index}`,
    message: `step ${index} done`,
    level: 'info',
    count: 1000 - index,
    sampleIds: [],
    trend: [],
    query: `message:"step ${index}"`,
  }));

test('Show more asks for the rows it needs, and every later request, refreshes too, asks for as many', () => {
  const { get, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  get('analyze').listeners.get('click')!();
  const answer = (patterns: number, extra: Record<string, unknown> = {}) =>
    receive({
      type: 'analysis',
      requestId: analysisRequests(messages).at(-1)!.requestId,
      analysis: {
        ...emptyAnalysis,
        patterns: patternsOf(patterns),
        totals: { patterns: 64, errorGroups: 0 },
        ...extra,
      },
    });
  assert.equal(analysisRequests(messages).at(-1)!.more, undefined, 'a first page asks for nothing more');
  answer(20);
  const content = get('analysisContent');
  const footer = () => content.querySelectorAll('.paged-footer')[0];
  assert.equal(footer().children[0].textContent, 'Show 20 more · 44 left');
  footer().children[0].listeners.get('click')!();
  assert.deepEqual(analysisRequests(messages).at(-1)!.more, { patterns: 40 });
  assert.equal(footer().children[0].textContent, 'Loading…', 'until the rows arrive');
  assert.equal(footer().children[1].textContent, 'Show less');
  answer(40);
  assert.equal(content.querySelectorAll('.group-row').length, 40);
  assert.equal(footer().children[0].textContent, 'Show 20 more · 24 left');
  assert.equal(content.querySelectorAll('.paged-rows.expanded').length, 1, 'the long list scrolls inside itself');
  // The refresh as logs arrive asks for as many.
  time.advance(6000);
  time.fireNew(() => receive({ ...railSnapshot, newest: 101 }));
  assert.deepEqual(analysisRequests(messages).at(-1)!.more, { patterns: 40 });
  answer(40);
  assert.equal(content.querySelectorAll('.group-row').length, 40);
  footer().children[1].listeners.get('click')!();
  assert.equal(content.querySelectorAll('.group-row').length, 20, 'Show less goes back to the first page');
  time.advance(6000);
  time.fireNew(() => receive({ ...railSnapshot, newest: 102 }));
  assert.equal(analysisRequests(messages).at(-1)!.more, undefined);
});

test('the error group count and new groups come from the totals, beyond the groups listed', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      errorGroups: errorGroupsOf(20),
      totals: { patterns: 0, errorGroups: 130, newErrorGroups: 4, operations: 0 },
      statusCodes: Array.from({ length: 10 }, (_, index) => ({ code: String(200 + index), count: 10 - index })),
      topValues: [{ field: 'service', label: 'service', total: 9, distinct: 12, values: [{ value: 'api', count: 9 }] }],
    },
  });
  const content = get('analysisContent');
  assert.equal(content.querySelectorAll('.tile-value')[2].textContent, '130');
  assert.ok(content.querySelectorAll('.tile-detail').some((detail) => detail.textContent === '4 new in this range'));
  assert.ok(
    content
      .querySelectorAll('.chart-section')
      .some((part) => part.children[0].children[1]?.textContent === 'Error groups · 130'),
  );
  const footers = content.querySelectorAll('.show-more').map((button) => button.textContent);
  assert.deepEqual(footers, ['Show 20 more · 110 left', 'Show 2 more · 2 left', 'Show 5 more · 11 left']);
  // Status codes are all sent: their next page needs no request.
  const requests = analysisRequests(messages).length;
  content.querySelectorAll('.show-more')[1].listeners.get('click')!();
  assert.equal(content.querySelectorAll('.bar-row').length, 11);
  assert.equal(analysisRequests(messages).length, requests);
  content.querySelectorAll('.show-more')[2].listeners.get('click')!();
  assert.deepEqual(analysisRequests(messages).at(-1)!.more, { values: 10 });
});

test('the crosshair marks the same bucket in every time chart, by pointer and by arrow keys', () => {
  const { get, receive, messages } = viewer();
  const from = Date.parse('2026-10-04T12:00:00Z');
  get('analyze').listeners.get('click')!();
  receive({
    type: 'analysis',
    requestId: analysisRequests(messages).at(-1)!.requestId,
    analysis: {
      ...emptyAnalysis,
      rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: false })),
      errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: bucket, anomalous: false })),
      warnings: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 2 })),
      latency: Array.from({ length: 4 }, (_, bucket) => ({
        bucket,
        average: 10 * (bucket + 1),
        p95: 40 * (bucket + 1),
        count: 1,
        anomalous: false,
      })),
      range: { from, to: from + 4 * 60000 },
    },
  });
  const content = get('analysisContent');
  const [volume] = content.querySelectorAll('.volume-chart');
  const [latency] = content.querySelectorAll('.latency-chart');
  assert.equal(volume.attributes.tabindex, '0', 'each chart takes focus');
  assert.equal(latency.attributes.tabindex, '0');
  const lines = () => content.querySelectorAll('.crosshair-line');
  const tooltip = () => content.querySelectorAll('.chart-tooltip')[0];
  const text = (element: Element): string => element.textContent + element.children.map(text).join(' ');
  // The test DOM's chart is 140 wide: four buckets of 35.
  volume.listeners.get('pointermove')!({ clientX: 40 });
  assert.deepEqual(
    lines().map((line) => line.attributes.visibility),
    ['visible', 'visible'],
  );
  assert.equal(lines()[1].attributes.x1, '240', 'the latency chart marks the same bucket');
  assert.equal(tooltip().hidden, false);
  assert.match(text(tooltip()), /Errors 1 .*Warnings 2 .*Other 7 .*Average 20 ms .*p95 80 ms/);
  latency.listeners.get('keydown')!({ key: 'ArrowRight', preventDefault() {} });
  assert.match(text(tooltip()), /Errors 2 .*Average 30 ms .*p95 120 ms/);
  assert.equal(lines()[0].attributes.x1, String(2 * (720 / 4) + (720 / 4 - 2) / 2));
  latency.listeners.get('keydown')!({ key: 'End', preventDefault() {} });
  assert.match(text(tooltip()), /Errors 3 /);
  latency.listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} });
  assert.equal(tooltip().hidden, true);
  assert.deepEqual(
    lines().map((line) => line.attributes.visibility),
    ['hidden', 'hidden'],
  );
  // Dragging out a window hides it.
  volume.listeners.get('pointermove')!({ clientX: 40 });
  volume.listeners.get('pointerdown')!({ button: 0, clientX: 40 });
  assert.equal(tooltip().hidden, true);
  volume.listeners.get('pointermove')!({ clientX: 110 });
  assert.equal(tooltip().hidden, true, 'not while dragging');
  volume.listeners.get('pointerup')!({ clientX: 110 });
  volume.listeners.get('pointermove')!({ clientX: 110 });
  assert.equal(tooltip().hidden, false);
  volume.listeners.get('pointerleave')!({});
  assert.equal(tooltip().hidden, true);
});

test('a focused chart shows the crosshair at its focused bar, and keeps it through a redraw', () => {
  const { get, receive, messages, dom } = viewer();
  const from = Date.parse('2026-10-04T12:00:00Z');
  get('analyze').listeners.get('click')!();
  const answer = () =>
    receive({
      type: 'analysis',
      requestId: analysisRequests(messages).at(-1)!.requestId,
      analysis: {
        ...emptyAnalysis,
        rate: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: 10, anomalous: bucket === 3 })),
        errors: Array.from({ length: 4 }, (_, bucket) => ({ bucket, count: bucket, anomalous: false })),
        latency: Array.from({ length: 4 }, (_, bucket) => ({
          bucket,
          average: 5,
          p95: 9,
          count: bucket ? 1 : 0,
          anomalous: false,
        })),
        range: { from, to: from + 4 * 60000 },
      },
    });
  answer();
  const content = get('analysisContent');
  const chart = (name: string) => content.querySelectorAll(name)[0];
  const tooltip = () => content.querySelectorAll('.chart-tooltip').find((element) => element.parent?.parent)!;
  const text = (element: Element): string => element.textContent + element.children.map(text).join(' ');
  const bar = chart('.volume-chart').querySelectorAll('.volume-bar')[3];
  assert.equal(bar.attributes['data-bucket'], '3');
  chart('.volume-chart').listeners.get('focusin')!({ target: bar });
  assert.match(text(tooltip()), /Errors 3 .*Unusually high for this range/);
  chart('.volume-chart').listeners.get('focusout')!({ relatedTarget: null });
  assert.equal(tooltip().hidden, true);
  chart('.latency-chart').focus();
  chart('.latency-chart').listeners.get('focusin')!({ target: chart('.latency-chart') });
  chart('.latency-chart').listeners.get('keydown')!({ key: 'Home', preventDefault() {} });
  assert.match(text(tooltip()), /Latency none timed/, 'a bucket with no durations says so');
  chart('.latency-chart').listeners.get('keydown')!({ key: 'ArrowRight', preventDefault() {} });
  chart('.latency-chart').listeners.get('keydown')!({ key: 'x', preventDefault() {} });
  // A refresh draws new charts; the focused one has focus and the crosshair again.
  answer();
  assert.equal(dom.activeElement, chart('.latency-chart'));
  assert.equal(tooltip().hidden, false);
  assert.match(text(tooltip()), /Errors 1 .*Average 5 ms/);
});
