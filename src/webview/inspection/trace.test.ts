import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer, railSnapshot, tracesReply, traceReply, clock } from '../../test/webview-harness';

test('the trace waterfall renders in the inspector with logs, and opens their context', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('ABC123');
  assert.equal(get('traceStatus').textContent, 'Loading…');
  assert.equal(get('inspectorBody').children[0], get('traceView'), 'the waterfall is the inspector body');
  const span = (spanId: string, depth: number, extra: Record<string, unknown> = {}) => ({
    spanId,
    name: `op ${spanId}`,
    service: 'api',
    kind: 'server',
    offsetMs: depth * 10,
    durationMs: 40,
    selfMs: 40 - depth * 25,
    depth,
    error: false,
    critical: depth === 0,
    attributes: { 'http.route': '/x' },
    events: [],
    ...extra,
  });
  receive({
    type: 'trace',
    trace: { traceId: 'other', spans: [], logs: [], services: [], durationMs: 0, errors: 0, omitted: 0, hotspots: [] },
  });
  assert.equal(get('traceStatus').textContent, 'Loading…', 'responses for another trace are ignored');
  receive({
    type: 'trace',
    trace: {
      traceId: 'abc123',
      durationMs: 50,
      services: ['api', 'db'],
      errors: 1,
      omitted: 0,
      hotspots: [
        { service: 'api', name: 'op a', count: 1, selfMs: 40, share: 0.727, errors: 0 },
        { service: 'db', name: 'op b', count: 1, selfMs: 15, share: 0.273, errors: 1 },
      ],
      spans: [span('a', 0), span('b', 1, { error: true, service: 'db', statusMessage: 'timeout' })],
      logs: [
        { id: 7, level: 'warn', message: 'slow query', offsetMs: 12, spanId: 'b', server: 'OTel · db' },
        { id: 8, level: 'info', message: 'stdout line', offsetMs: 30 },
      ],
    },
  });
  assert.match(get('traceStatus').textContent, /^2 services · 2 spans · 50 ms · 1 error · 2 logs/);
  const rows = get('traceRows').children;
  assert.deepEqual(
    rows.map((row) => row.className),
    ['trace-span trace-critical', 'trace-span trace-error', 'trace-log', 'trace-section', 'trace-log'],
  );
  assert.equal(rows[1].children[0].children[0].textContent, '⚠ op b');
  assert.equal(rows[1].children[2].children[0].children[0].style.left, '20%');
  assert.equal(rows[1].children[2].children[0].children[0].style.width, '80%');
  assert.equal(rows[1].children[0].title, "op b (server). Show this span's attributes and events.");
  assert.deepEqual(
    [rows[0].children[4].textContent, rows[1].children[4].textContent],
    ['40 ms', '15 ms'],
    'self time excludes children',
  );
  assert.equal(rows[2].children.length, 5, 'log rows keep the column count');

  // Hotspots rank operations by self time and lead to their span.
  assert.equal(get('traceHotspots').hidden, false);
  const hotspots = get('traceHotspotList').children.map((item) => item.children[0]);
  assert.deepEqual(
    hotspots.map((button) => button.children[2].textContent),
    ['40 ms · 73%', '15 ms · 27%'],
  );
  assert.equal(hotspots[1].className, 'trace-hotspot trace-hotspot-error');
  assert.equal(hotspots[1].children[1].children[0].style.width, '37.5%');
  get('traceHotspotList').listeners.get('click')!({ target: { closest: () => hotspots[1] } });
  // The hotspot opens the span it leads to, so the waterfall is drawn again with its details under it.
  const opened = get('traceRows').children;
  assert.deepEqual(
    opened.map((row) => row.className),
    [
      'trace-span trace-critical',
      'trace-span trace-error selected trace-flash',
      'trace-detail',
      'trace-log',
      'trace-section',
      'trace-log',
    ],
  );
  assert.equal(opened[1].scrollIntoViewCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'span', traceId: 'abc123', spanId: 'b' });
  assert.match(opened[2].querySelector('.trace-detail-error')!.textContent, /^Error: timeout$/);
  const log = opened[3].children[0].children[0];
  get('traceRows').listeners.get('click')!({
    target: { closest: (selector: string) => (selector === '.trace-log-button' ? log : undefined) },
  });
  assert.equal(get('contextDialog').open, true);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'context', id: 7 });
});

test('a trace without spans explains how to collect them, and Filter logs by trace applies a query', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('abc123');
  receive({
    type: 'trace',
    trace: { traceId: 'abc123', durationMs: 0, services: [], errors: 0, omitted: 0, hotspots: [], spans: [], logs: [] },
  });
  assert.equal(get('traceHotspots').hidden, true);
  assert.match(get('traceStatus').textContent, /Choose Receive OpenTelemetry in Add logs/);
  get('traceFilter').listeners.get('click')!();
  assert.equal(get('inspector').hidden, true, 'leaving the Requests tab closes the waterfall');
  assert.equal(app.views.active(), 'logs');
  assert.equal(app.search.query(), 'traceId:abc123');
  assert.equal(messages.at(-1)?.type, 'snapshot');
});

test('a trace closes with the inspector, Escape, or leaving the tab, and a late reply is ignored', () => {
  const routes: [string, (t: ReturnType<typeof viewer>) => void][] = [
    ['the close button', ({ get }) => get('inspectorClose').listeners.get('click')!()],
    [
      'Escape in the inspector',
      ({ get }) => get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} }),
    ],
    ['the Logs tab', ({ get }) => get('logsTab').listeners.get('click')!()],
    ['another tab', ({ get }) => get('analyze').listeners.get('click')!()],
    ['Show this trace’s logs', ({ get }) => get('traceFilter').listeners.get('click')!()],
  ];
  for (const [name, close] of routes) {
    const t = viewer();
    const { get, app, dom, receive } = t;
    get('traces').listeners.get('click')!();
    receive(tracesReply('f1', 'f2'));
    const row = get('tracesRows').children[0];
    get('tracesRows').listeners.get('click')!({ target: { closest: () => row } });
    receive(traceReply('f1'));
    assert.equal(get('traceRows').children.length, 1, name);
    close(t);
    assert.equal(get('inspector').hidden, true, name);
    assert.equal(dom.body.dataset.inspector, undefined, name);
    assert.equal(get('traceRows').children.length, 0, `${name}: the waterfall is cleared`);
    assert.equal(row.classList.contains('selected'), false, `${name}: the row is unmarked`);
    receive(traceReply('f1'));
    assert.equal(get('traceRows').children.length, 0, `${name}: a late reply is ignored`);
    if (name === 'the close button' || name.startsWith('Escape'))
      assert.equal(app.views.active(), 'traces', `${name}: the list stays`);
  }
});

test('Show this trace’s logs applies the trace to the search and leaves the Requests tab', () => {
  const { get, app, dom, receive } = viewer();
  app.traceView.show('abc123');
  receive(traceReply('abc123'));
  get('traceFilter').listeners.get('click')!();
  assert.equal(app.search.query(), 'traceId:abc123');
  assert.equal(app.views.active(), 'logs');
  assert.equal(dom.body.dataset.inspector, undefined);
});

const waterfallSpan = (spanId: string, depth: number, extra: Record<string, unknown> = {}) => ({
  spanId,
  name: `op ${spanId}`,
  service: 'api',
  kind: 'server',
  offsetMs: depth * 10,
  durationMs: 40,
  selfMs: 30,
  depth,
  error: false,
  critical: depth === 0,
  attributes: {},
  events: [],
  ...extra,
});

const waterfall = (extra: Record<string, unknown> = {}) => ({
  traceId: 'abc123',
  durationMs: 50,
  services: ['api'],
  errors: 0,
  omitted: 0,
  hotspots: [],
  spans: [waterfallSpan('a', 0), waterfallSpan('b', 1), waterfallSpan('c', 1)],
  logs: [],
  ...extra,
});

const spanTarget = (row: Element) => ({
  target: { closest: (selector: string) => (selector === '.trace-span' ? row : undefined) },
});

const spanKey = (key: string, row: Element) => {
  const event = { key, target: row, prevented: false, preventDefault: () => (event.prevented = true) };
  return event;
};

const spanReply = (spanId: string, extra: Record<string, unknown> = {}) => ({
  type: 'span',
  traceId: 'abc123',
  spanId,
  detail: {
    traceId: 'abc123',
    spanId,
    parentSpanId: 'a',
    name: `op ${spanId}`,
    service: 'api',
    kind: 'server',
    scope: 'http-lib',
    startMs: 0,
    durationMs: 40,
    selfMs: 30,
    error: false,
    attributes: { 'http.route': '/x', retries: 2, 'db.statement': 'x'.repeat(200) },
    events: [
      { offsetMs: 25, name: 'retry', attributes: { attempt: 2 } },
      { offsetMs: 30, name: 'done', attributes: {} },
    ],
    ...extra,
  },
});

const detailOf = (get: (id: string) => Element) =>
  get('traceRows').children.find((row) => row.className === 'trace-detail')!;

test('a span row opens its details on a click, with every attribute and event from the host', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  const rows = () => get('traceRows').children;
  assert.deepEqual(
    rows().map((row) => [row.dataset.spanId, row.tabIndex, row.attributes['aria-expanded']]),
    [
      ['a', 0, 'false'],
      ['b', -1, 'false'],
      ['c', -1, 'false'],
    ],
    'the first span is the one tab stop',
  );
  get('traceRows').listeners.get('click')!(spanTarget(rows()[1]));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'span', traceId: 'abc123', spanId: 'b' });
  assert.deepEqual(
    rows().map((row) => [row.dataset.spanId ?? row.className, row.tabIndex, row.attributes['aria-expanded']]),
    [
      ['a', -1, 'false'],
      ['b', 0, 'true'],
      ['trace-detail', -1, undefined],
      ['c', -1, 'false'],
    ],
    'the open span is the tab stop, with its details directly under it',
  );
  assert.equal(rows()[1].focusCalls.length, 1, 'focus stays on the row that was opened');
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'Loading…');
  assert.deepEqual(
    detailOf(get)
      .querySelector('.trace-detail-actions')!
      .children.map((button) => [button.dataset.spanAction, button.textContent]),
    [
      ['logs', 'Show this span’s logs'],
      ['copyId', 'Copy span ID'],
      ['copy', 'Copy span'],
    ],
  );

  // Replies for another span or trace are not for this one.
  receive(spanReply('c'));
  receive({ ...spanReply('b'), traceId: 'other' });
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'Loading…');
  receive(spanReply('b'));
  const content = detailOf(get).children[0];
  assert.match(
    content.querySelector('.trace-detail-facts')!.textContent,
    /^api · server · 40 ms, 30 ms of it its own · starts at \+10 ms · http-lib$/,
  );
  assert.deepEqual(
    content.children.map((child) => child.textContent || child.className),
    [
      content.children[0].textContent,
      'trace-detail-actions',
      'Attributes',
      '',
      'Events · 2',
      '+25 ms · retry',
      '',
      '+30 ms · done',
    ].map((text, index) => (index === 3 || index === 6 ? content.children[index].className : text)),
  );
  const names = (list: Element) => list.querySelectorAll('.event-field-name').map((name) => name.textContent);
  const lists = content.querySelectorAll('.event-fields');
  assert.deepEqual(names(lists[0]), ['span id', 'parent span id', 'http.route', 'retries', 'db.statement']);
  assert.equal(lists[0].attributes['aria-label'], 'Span attributes');
  assert.equal(
    lists[0].querySelectorAll('.event-field-value')[4].textContent,
    'x'.repeat(200),
    'a long value is kept whole',
  );
  assert.equal(lists[1].attributes['aria-label'], 'Attributes of retry');
  assert.equal(lists.length, 2, 'an event with no attributes has no list');
  assert.equal(content.querySelectorAll('.field-filter').length, 0, 'span details offer no log filters');

  // Selecting text inside the details does not close them.
  get('traceRows').listeners.get('click')!({
    target: { closest: (selector: string) => (selector === '.trace-detail' ? content : undefined) },
  });
  assert.ok(detailOf(get));
});

test('a span that is gone or fails to load says so in its details', () => {
  const { get, app, receive } = viewer();
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[1]));
  receive({ type: 'span', traceId: 'abc123', spanId: 'b' });
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'This span is no longer retained.');
  assert.equal(detailOf(get).querySelectorAll('.event-fields').length, 0);
  assert.equal(detailOf(get).querySelector('.trace-detail-actions')!.children.length, 3, 'its actions stay');
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[3]));
  receive({ type: 'viewError', view: 'span', traceId: 'abc123', spanId: 'b', message: 'old' });
  assert.equal(detailOf(get).querySelector('.trace-detail-note')!.textContent, 'Loading…', 'for another span');
  receive({ type: 'viewError', view: 'span', traceId: 'abc123', spanId: 'c', message: 'store closed' });
  assert.equal(
    detailOf(get).querySelector('.trace-detail-note')!.textContent,
    'Could not load this span: store closed',
  );
  assert.equal(get('traceRows').children.filter((row) => row.className === 'trace-detail').length, 1);
});

test('span rows work from the keyboard: arrows move the tab stop, Enter and Space open and close', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  const rows = () => get('traceRows').children;
  const press = (key: string, row: Element) => {
    const event = spanKey(key, row);
    get('traceRows').listeners.get('keydown')!(event);
    return event;
  };
  const [a, b, c] = rows();
  assert.equal(press('ArrowUp', a).prevented, false, 'nothing above the first');
  assert.equal(press('ArrowDown', a).prevented, true);
  assert.deepEqual([a.tabIndex, b.tabIndex, c.tabIndex], [-1, 0, -1]);
  assert.equal(b.focusCalls.length, 1);
  press('End', b);
  assert.deepEqual([a.tabIndex, b.tabIndex, c.tabIndex], [-1, -1, 0]);
  assert.equal(press('ArrowDown', c).prevented, false, 'nothing below the last');
  press('ArrowUp', c);
  assert.equal(b.focusCalls.length, 2);
  press('Home', b);
  assert.equal(a.focusCalls.length, 1);
  assert.equal(press('x', a).prevented, false);

  const open = press('Enter', a);
  assert.equal(open.prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'span', traceId: 'abc123', spanId: 'a' });
  assert.equal(rows()[0].attributes['aria-expanded'], 'true');
  assert.equal(rows()[0].focusCalls.length, 1, 'the redrawn row keeps focus');
  assert.equal(rows()[1].className, 'trace-detail');
  const messageCount = messages.length;
  press('Enter', rows()[0]);
  assert.equal(rows()[0].attributes['aria-expanded'], 'false');
  assert.equal(
    rows().some((row) => row.className === 'trace-detail'),
    false,
  );
  assert.ok(rows()[0].focusCalls.length >= 1, 'closing returns focus to the row');
  assert.equal(messages.length, messageCount, 'closing asks the host for nothing');
  press(' ', rows()[1]);
  assert.equal(rows()[1].attributes['aria-expanded'], 'true');
  // A key pressed on a button inside the details is not a row's.
  const inner = spanKey('Enter', { classList: { contains: () => false } } as unknown as Element);
  get('traceRows').listeners.get('keydown')!(inner);
  assert.equal(inner.prevented, false);
});

test('a span’s buttons show its logs or copy its ids and JSON, and the trace has Copy trace ID', () => {
  const { get, app, receive, messages } = viewer();
  app.traceView.show('ABC123');
  receive({ type: 'trace', trace: waterfall() });
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[1]));
  receive(spanReply('b'));
  const button = (action: string) =>
    detailOf(get)
      .querySelector('.trace-detail-actions')!
      .children.find((child) => child.dataset.spanAction === action)!;
  const press = (action: string) =>
    get('traceRows').listeners.get('click')!({
      target: { closest: (selector: string) => (selector === '[data-span-action]' ? button(action) : undefined) },
    });
  press('copyId');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'copySpan',
    traceId: 'abc123',
    spanId: 'b',
    whole: false,
  });
  press('copy');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'copySpan',
    traceId: 'abc123',
    spanId: 'b',
    whole: true,
  });
  assert.ok(detailOf(get), 'copying leaves the details open');
  get('traceCopyId').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'copySpan', traceId: 'abc123' });
  press('logs');
  assert.equal(app.views.active(), 'logs');
  assert.equal(app.search.query(), 'traceId:abc123 spanId:b');
});

test('an open waterfall loads again as spans arrive, keeps the open span, and reports a failure', () => {
  const { get, app, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  const requests = () => messages.filter((message) => message.type === 'trace').length;
  app.traceView.show('abc123');
  receive({ type: 'trace', trace: waterfall() });
  get('traceRows').listeners.get('click')!(spanTarget(get('traceRows').children[1]));
  receive(spanReply('b'));
  const rows = get('traceRows').children;
  const revision = (tracesRevision: number) => () => receive({ ...railSnapshot, tracesRevision });
  assert.equal(time.fireNew(revision(0)), 0);
  assert.equal(requests(), 1);
  assert.ok(time.fireNew(revision(1)) >= 1, 'the open list and the waterfall both follow');
  assert.equal(requests(), 2, 'a changed revision asks for the trace again');
  receive({ type: 'trace', trace: waterfall() });
  assert.equal(get('traceRows').children, rows, 'an unchanged trace is not drawn again');
  assert.ok(detailOf(get).querySelector('.event-fields'), 'its open span keeps what it showed');

  time.fireNew(revision(2));
  receive({
    type: 'trace',
    trace: waterfall({ spans: [...waterfall().spans, waterfallSpan('d', 2)], durationMs: 60 }),
  });
  assert.deepEqual(
    get('traceRows').children.map((row) => row.dataset.spanId ?? row.className),
    ['a', 'b', 'trace-detail', 'c', 'd'],
  );
  assert.equal(get('traceRows').children[1].attributes['aria-expanded'], 'true');
  // A span that has left the store takes its details with it.
  time.fireNew(revision(3));
  receive({ type: 'trace', trace: waterfall({ spans: [waterfallSpan('a', 0), waterfallSpan('c', 1)], omitted: 1 }) });
  assert.deepEqual(
    get('traceRows').children.map((row) => row.dataset.spanId ?? row.className),
    ['a', 'c'],
  );
  receive({ type: 'viewError', view: 'trace', traceId: 'other', message: 'not this one' });
  assert.match(get('traceStatus').textContent, /spans/);
  receive({ type: 'viewError', view: 'trace', traceId: 'abc123', message: 'store closed' });
  assert.equal(get('traceStatus').textContent, 'Could not load this trace: store closed');
});

test('a waterfall lists logs of spans it leaves out under their own heading', () => {
  const { get, app, receive } = viewer();
  app.traceView.show('abc123');
  receive({
    type: 'trace',
    trace: waterfall({
      omitted: 1,
      logs: [
        { id: 1, level: 'info', message: 'from a span left out', offsetMs: 5, spanId: 'zz', spanOmitted: true },
        { id: 2, level: 'info', message: 'no span', offsetMs: 6 },
        { id: 3, level: 'info', message: 'from a span shown', offsetMs: 7, spanId: 'b' },
      ],
    }),
  });
  const rows = get('traceRows').children;
  assert.deepEqual(
    rows.map((row) => row.dataset.spanId ?? row.className),
    ['a', 'b', 'trace-log', 'c', 'trace-section', 'trace-log', 'trace-section', 'trace-log'],
  );
  assert.equal(rows[4].children[0].textContent, 'Logs of spans not shown');
  assert.equal(rows[6].children[0].textContent, 'Logs not linked to a received span');
});

test('a waterfall says when it read only the newest logs of its trace', () => {
  const { get, app, receive } = viewer();
  app.traceView.show('abc123');
  const logs = [{ id: 1, level: 'info', message: 'one', offsetMs: 1 }];
  receive({ type: 'trace', trace: waterfall({ logs, omitted: 1 }) });
  assert.doesNotMatch(get('traceStatus').textContent, /logs shown/);
  receive({ type: 'trace', trace: waterfall({ logs, omitted: 1, logsLimited: true }) });
  assert.match(get('traceStatus').textContent, /spans shown · Newest 1 logs shown$/);
  receive({ type: 'trace', trace: waterfall({ spans: [], logs, logsLimited: true }) });
  assert.match(get('traceStatus').textContent, /No spans were received for it\. Newest 1 logs shown\.$/);
});
