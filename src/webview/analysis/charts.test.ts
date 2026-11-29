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
  assert.match(bar.children[0].textContent, /selected · 30 logs, 4 errors$/);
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

test('Analyze lists 20 error groups with Show all N, and keeps showing all as it refreshes', () => {
  const { get, receive, messages } = viewer();
  get('analyze').listeners.get('click')!();
  const answer = (groups: number) =>
    receive({
      type: 'analysis',
      requestId: analysisRequests(messages).at(-1)!.requestId,
      analysis: { ...emptyAnalysis, errorGroups: errorGroupsOf(groups) },
    });
  const groupRows = () => get('analysisContent').querySelectorAll('.group-row');
  const showAll = () => get('analysisContent').querySelectorAll('.show-more')[0];
  answer(25);
  assert.equal(groupRows().length, 20);
  assert.equal(showAll().textContent, 'Show all 25');
  assert.equal(showAll().dataset.term, undefined, 'it is not a way into the logs');
  assert.equal(showAll().dataset.source, undefined);
  showAll().listeners.get('click')!();
  assert.equal(groupRows().length, 25);
  assert.equal(showAll(), undefined, 'the button removes itself');
  // A later answer keeps showing all of them.
  answer(26);
  assert.equal(groupRows().length, 26);
  assert.equal(showAll(), undefined);
  // Once 20 or fewer remain, the choice is forgotten.
  answer(5);
  assert.equal(groupRows().length, 5);
  answer(30);
  assert.equal(groupRows().length, 20);
  assert.equal(showAll().textContent, 'Show all 30');
});
