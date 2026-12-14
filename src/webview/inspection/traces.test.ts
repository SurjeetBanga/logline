import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Element,
  clickOn,
  rowButton,
  viewer,
  railSnapshot,
  tracesReply,
  traceReply,
  sent,
  clock,
} from '../../test/webview-harness';

const request = (fields: Record<string, unknown>) => ({
  name: 'GET /x',
  service: 'api',
  services: ['api'],
  startMs: 1000,
  durationMs: 10,
  spans: 0,
  logs: 1,
  errors: 0,
  ...fields,
});
const stat = (operation: string, count: number, share: number, extra: Record<string, unknown> = {}) => ({
  operation,
  count,
  errors: 0,
  p50: 10,
  p95: 20,
  totalMs: share * 1000,
  share,
  status: { ok: count, client: 0, server: 0 },
  ...extra,
});
const reply = (requests: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
  type: 'traces',
  operations: [],
  operationTotal: 0,
  requests,
  total: requests.length,
  withSpans: requests.filter((entry) => entry.spans).length,
  ...extra,
});

test('the Requests tab lists requests, filters them from its rail, and opens a waterfall beside them', () => {
  const { get, app, dom, receive, messages } = viewer();
  get('traces').listeners.get('click')!();
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('tracesView').hidden, false);
  assert.equal(get('logsView').hidden, true, 'the list replaces the table');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'traces' });
  receive(
    reply(
      [
        request({
          traceId: 'f1',
          name: 'POST /checkout',
          operation: 'POST /checkout',
          services: ['api', 'payments'],
          durationMs: 120,
          spans: 3,
          logs: 4,
          errors: 1,
          status: 500,
        }),
        request({
          traceId: 'f2',
          name: 'GET /health',
          operation: 'GET /health',
          startMs: 900,
          durationMs: 4,
          spans: 1,
          logs: 0,
        }),
        request({
          requestId: 'req_9',
          name: 'job started',
          service: 'worker',
          services: ['worker'],
          startMs: 800,
          durationMs: 30,
          logs: 2,
        }),
      ],
      { operations: [stat('POST /checkout', 1, 0.8), stat('GET /health', 1, 0.2)], operationTotal: 2 },
    ),
  );
  assert.match(get('tracesStatus').textContent, /^2 operations · 3 requests · 1 with errors/);
  assert.equal(get('requestsEmpty').hidden, true);
  assert.doesNotMatch(get('tracesStatus').className, /announced/, 'the status line shows');
  assert.equal(get('requestsHint').hidden, true, 'requests with spans need no hint');
  assert.equal(get('requestsTitle').textContent, 'Recent requests');
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.key),
    ['f1', 'f2', 'request:req_9'],
  );
  assert.equal(get('tracesRows').children[0].className, 'traces-row trace-error');
  assert.equal(get('tracesRows').children[0].children[2].className, 'request-status status-error');
  // The rail lists each service with its requests, and the filters.
  const railButton = (key: string) =>
    get('tabRailList')
      .children.map((child) => child.children[0])
      .find((button) => button?.dataset.railKey === key)!;
  assert.equal(get('tabRailTitle').textContent, 'Services');
  assert.equal(railButton('service:api').attributes['aria-pressed'], 'true');
  railButton('service:api').listeners.get('click')!();
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.key),
    ['f1', 'request:req_9'],
    'a request through another service stays',
  );
  railButton('service:api').listeners.get('click')!();
  railButton('errors').listeners.get('click')!();
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.key),
    ['f1'],
  );
  const row = get('tracesRows').children[0];
  get('tracesRows').listeners.get('click')!({ target: { closest: () => row } });
  assert.equal(get('tracesView').hidden, false, 'the list stays beside the waterfall');
  assert.equal(dom.body.dataset.inspector, 'trace');
  assert.equal(get('inspector').hidden, false);
  assert.equal(get('inspectorTitle').textContent, 'POST /checkout · f1');
  assert.equal(get('traces').attributes['aria-selected'], 'true', 'a trace belongs to the Requests tab');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 'f1' });
  get('inspectorClose').listeners.get('click')!();
  assert.equal(get('tracesView').hidden, false);
  assert.equal(get('inspector').hidden, true);
  railButton('errors').listeners.get('click')!();
  app.traceView.show('abc');
  assert.equal(get('inspector').hidden, false, 'a trace opened from elsewhere also opens in the Requests tab');
  get('inspectorClose').listeners.get('click')!();
  receive(reply([]));
  // An empty tab says so in a card, which offers the receiver; the status line is left to screen readers.
  assert.equal(get('tracesStatus').textContent, 'No requests yet');
  assert.match(get('tracesStatus').className, /announced/);
  const card = () => get('requestsEmpty').children[0];
  assert.equal(get('requestsEmpty').hidden, false);
  assert.equal(card().children[0].children[0].textContent, 'No requests yet');
  assert.match(card().children[0].children[1].textContent, /^Requests appear from logs that name a method and path/);
  const start = card().children[1].children[0];
  assert.equal(start.textContent, 'Receive OpenTelemetry');
  get('requestsEmpty').listeners.get('click')!({ target: start });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: true });
  assert.equal(get('requestOperations').hidden, true);
  assert.equal(get('requestRecent').hidden, true);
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
    otlp: { running: true, endpoint: 'http://127.0.0.1:4318' },
  });
  assert.equal(card().children.length, 1, 'a running receiver is not offered again');
  assert.match(card().children[0].children[1].textContent, /listens on http:\/\/127\.0\.0\.1:4318/);
  const shown = card();
  get('logsTab').listeners.get('click')!();
  get('traces').listeners.get('click')!();
  receive(reply([]));
  assert.equal(card(), shown, 'the same card stays while it says the same, keeping focus on it');
});

test('choosing an operation lists only its requests, and a request without spans opens its log timeline', () => {
  const { get, receive, messages } = viewer();
  get('traces').listeners.get('click')!();
  const operations = [stat('GET /orders/*', 412, 0.6), stat('POST /checkout', 188, 0.4, { errors: 12 })];
  receive(
    reply([request({ requestId: 'req_7c1a', name: 'POST /checkout', operation: 'POST /checkout', status: 200 })], {
      operations,
      operationTotal: 2,
    }),
  );
  assert.equal(get('requestsHint').hidden, false, 'without spans, a line offers them');
  const table = get('requestOperationTable');
  const rows = () => table.querySelectorAll('.op-row');
  assert.deepEqual(
    rows().map((row) => row.dataset.operation),
    ['GET /orders/*', 'POST /checkout'],
    'the most request time first',
  );
  // A heading sorts the operations; the same heading again reverses them.
  const heading = (key: string) => table.querySelectorAll('.op-sort').find((item) => item.dataset.sort === key)!;
  heading('operations|errors').listeners.get('click')!();
  assert.deepEqual(
    rows().map((row) => row.dataset.operation),
    ['POST /checkout', 'GET /orders/*'],
  );
  const checkout = rows()[0];
  table.listeners.get('click')!(clickOn('.op-row', checkout));
  assert.deepEqual(sent(messages).at(-1), { type: 'traces', operation: 'POST /checkout' });
  assert.equal(get('requestsTitle').textContent, 'Recent POST /checkout requests');
  assert.equal(rows()[0].attributes['aria-pressed'], 'true');
  // An answer for every operation, asked for before, is not this one.
  receive(reply([request({ traceId: 'zz' })], { operations, operationTotal: 2 }));
  assert.equal(get('tracesRows').children.length, 0);
  receive(
    reply(
      [
        request({ requestId: 'req_7c1a', name: 'POST /checkout', operation: 'POST /checkout', status: 402 }),
        request({ eventId: 77, name: 'POST /checkout', operation: 'POST /checkout', startMs: 500 }),
      ],
      { operations, operationTotal: 2, operation: 'POST /checkout' },
    ),
  );
  assert.equal(get('requestsAll').hidden, false);
  const [first] = get('tracesRows').children;
  assert.equal(first.children[1].children[0].textContent, 'req_7c1a', 'the id names a request of the operation');
  assert.equal(first.children[2].className, 'request-status status-warning');
  get('tracesRows').listeners.get('click')!({ target: { closest: () => first } });
  assert.deepEqual(sent(messages).at(-1), { type: 'trace', traceId: 'req_7c1a', by: 'requestId' });
  assert.equal(get('inspectorTitle').textContent, 'POST /checkout · req_7c1a');
  assert.equal(get('traceCopyId').hidden, true, 'a request id is not a trace id to copy');
  assert.equal(first.classList.contains('selected'), true);
  receive({
    type: 'trace',
    by: 'requestId',
    trace: {
      traceId: 'req_7c1a',
      durationMs: 182,
      services: [],
      spans: [],
      errors: 0,
      omitted: 0,
      hotspots: [],
      logs: [
        { id: 3, level: 'info', message: 'completed', offsetMs: 182, server: 'api' },
        { id: 1, level: 'info', message: 'started', offsetMs: 0, server: 'api' },
        { id: 2, level: 'error', message: 'declined', offsetMs: 110, server: 'payments' },
      ],
    },
  });
  assert.match(get('traceStatus').textContent, /^3 retained logs with this request id over 182 ms/);
  assert.deepEqual(
    get('traceRows').children.map((row) => row.querySelector('.trace-log-button')!.dataset.id),
    ['1', '2', '3'],
    'in time order',
  );
  assert.equal(get('traceRows').children[1].children[3].textContent, '+110 ms');
  assert.equal(get('traceWaterfall').disabled, true, 'no spans, no waterfall');
  assert.equal(get('traceTimeline').attributes['aria-pressed'], 'true');
  get('traceFilter').listeners.get('click')!();
  assert.match(get('search').value, /requestId:"req_7c1a"/);
  // A log with neither id shows the logs around it.
  get('traces').listeners.get('click')!();
  receive(reply([request({ eventId: 77, name: 'GET /x' })], { operation: 'POST /checkout' }));
  get('tracesRows').listeners.get('click')!({ target: { closest: () => get('tracesRows').children[0] } });
  assert.deepEqual(sent(messages).at(-1), { type: 'context', id: 77 });
  // All operations lists every request again.
  get('requestsAll').listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'traces' });
});

test('a trace with spans switches between its waterfall and its log timeline', () => {
  const { get, app, receive } = viewer();
  app.traceView.show('f1');
  const withLog = traceReply('f1');
  withLog.trace.logs = [
    { id: 5, level: 'warn', message: 'retrying', offsetMs: 4, spanId: 'a', server: 'api' },
  ] as never;
  receive(withLog);
  assert.equal(get('traceWaterfall').disabled, false);
  assert.equal(get('traceWaterfall').attributes['aria-pressed'], 'true');
  assert.deepEqual(
    get('traceRows').children.map((row) => row.className),
    ['trace-span trace-critical', 'trace-log'],
    'the span, with its log under it',
  );
  get('traceTimeline').listeners.get('click')!();
  assert.equal(get('traceTimeline').attributes['aria-pressed'], 'true');
  assert.deepEqual(
    get('traceRows').children.map((row) => row.className),
    ['trace-log'],
    'only its logs',
  );
  get('traceWaterfall').listeners.get('click')!();
  assert.equal(get('traceRows').children.length, 2);
});

const LONG_TRACE = 'abcdef0123456789';

test('a trace opens beside the Requests list from every place that names one', () => {
  const entries: [string, (t: ReturnType<typeof viewer>) => void][] = [
    [
      'a trace row',
      ({ get }) => {
        get('traces').listeners.get('click')!();
      },
    ],
    [
      'a log row',
      ({ get }) =>
        get('logs').listeners.get('click')!(
          clickOn('.row-trace-button', { dataset: { traceId: LONG_TRACE } } as unknown as Element),
        ),
    ],
    [
      'the Trace action of an event',
      ({ get, receive }) => {
        get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
        receive({ type: 'details', id: 42, text: 'raw', exceptions: [], traceId: LONG_TRACE });
        const trace = get('inspectorBody').querySelector('.trace-button')!;
        get('inspectorBody').listeners.get('click')!(clickOn('.trace-button', trace));
      },
    ],
    [
      'the surrounding logs',
      ({ get, app, receive }) => {
        app.inspection.showContext(42);
        receive({
          type: 'context',
          id: 42,
          missing: false,
          events: [{ id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' }],
        });
        receive({ type: 'details', target: 'context', id: 42, text: 'raw', exceptions: [], traceId: LONG_TRACE });
        const trace = get('contextDetails').querySelector('.trace-button')!;
        get('contextDetails').listeners.get('click')!(clickOn('.trace-button', trace));
      },
    ],
    [
      'a snapshot that opens one',
      ({ receive }) =>
        receive({
          type: 'snapshot',
          generation: 1,
          newest: 100,
          status: 'Running',
          command: '',
          running: true,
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
          openTrace: LONG_TRACE.toUpperCase(),
        }),
    ],
  ];
  for (const [name, choose] of entries) {
    const t = viewer();
    const { get, app, dom, receive, messages } = t;
    choose(t);
    if (name === 'a trace row') {
      receive(tracesReply(LONG_TRACE, 'other'));
      const row = get('tracesRows').children[0];
      get('tracesRows').listeners.get('click')!({ target: { closest: () => row } });
      assert.equal(row.classList.contains('selected'), true, 'the chosen row is marked');
      assert.equal(get('tracesRows').children[1].classList.contains('selected'), false, name);
    }
    assert.equal(app.views.active(), 'traces', name);
    assert.equal(get('tracesView').hidden, false, `${name}: the list stays shown`);
    assert.equal(get('logsView').hidden, true, name);
    assert.equal(dom.body.dataset.inspector, 'trace', name);
    assert.equal(get('inspector').hidden, false, name);
    assert.equal(
      get('inspectorTitle').textContent,
      name === 'a trace row' ? `GET /${LONG_TRACE} · abcdef01…6789` : 'Trace abcdef01…6789',
      name,
    );
    assert.equal(get('inspectorTitle').title, LONG_TRACE, `${name}: the tooltip has the whole id`);
    assert.equal(get('inspectorBody').children[0], get('traceView'), name);
    assert.deepEqual(
      sent(messages)
        .filter((message) => message.type === 'traces' || message.type === 'trace')
        .map((message) => message.type),
      ['traces', 'trace'],
      `${name}: the list loads, then the waterfall`,
    );
    assert.deepEqual(sent(messages).at(-1), { type: 'trace', traceId: LONG_TRACE }, name);
    receive(traceReply(LONG_TRACE));
    assert.equal(get('traceRows').children.length, 1, name);
  }
});

test('a short trace id shows whole in the inspector title, and Enter on a list row opens it', () => {
  const { get, app, receive, messages } = viewer();
  get('traces').listeners.get('click')!();
  receive(tracesReply('f1', 'f2'));
  const row = get('tracesRows').children[1];
  let prevented = false;
  get('tracesRows').listeners.get('keydown')!({
    key: 'Enter',
    target: { closest: () => row },
    preventDefault: () => (prevented = true),
  });
  assert.equal(prevented, true);
  assert.equal(get('inspectorTitle').textContent, 'GET /f2 · f2');
  assert.equal(row.classList.contains('selected'), true);
  assert.deepEqual(sent(messages).at(-1), { type: 'trace', traceId: 'f2' });
  // Choosing another trace replaces it.
  const first = get('tracesRows').children[0];
  get('tracesRows').listeners.get('click')!({ target: { closest: () => first } });
  assert.equal(get('inspectorTitle').textContent, 'GET /f1 · f1');
  assert.equal(first.classList.contains('selected'), true);
  assert.equal(row.classList.contains('selected'), false);
  assert.equal(app.views.active(), 'traces');
  receive(traceReply('f2'));
  assert.equal(get('traceRows').children.length, 0, 'the reply for the replaced trace is ignored');
  receive(traceReply('f1'));
  assert.equal(get('traceRows').children.length, 1);
});

test('the Requests list loads again when spans arrive, keeps its rows when nothing changed, and reports a failure', () => {
  const { get, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  const trace = (traceId: string, errors = 0) =>
    request({ traceId, name: `GET /${traceId}`, spans: 1, logs: 0, errors });
  const requests = () => messages.filter((message) => message.type === 'traces').length;
  get('traces').listeners.get('click')!();
  receive(reply([trace('f1'), trace('f2')]));
  const rows = get('tracesRows').children;
  const spans = (tracesRevision: number) => () => receive({ ...railSnapshot, tracesRevision });
  assert.equal(time.fireNew(spans(0)), 0, 'nothing changed');
  assert.equal(time.fireNew(spans(1)), 1);
  assert.equal(time.delays.at(-1), 5000);
  assert.equal(requests(), 2, 'a changed revision asks for the list again');
  receive(reply([trace('f1'), trace('f2')]));
  assert.equal(get('tracesRows').children, rows, 'an unchanged list is not drawn again');

  // The row holding focus keeps it through a redraw.
  get('tracesRows').children[1].focus();
  time.fireNew(spans(2));
  receive(reply([trace('f1'), trace('f2', 1)]));
  assert.notEqual(get('tracesRows').children, rows);
  assert.equal(get('tracesRows').children[1].dataset.key, 'f2');
  assert.equal(get('tracesRows').children[1].focusCalls.length, 1);

  time.fireNew(spans(3));
  receive({ type: 'viewError', view: 'traces', message: 'store unavailable' });
  assert.equal(get('tracesStatus').textContent, 'Could not load requests: store unavailable');
  receive(reply([trace('f1'), trace('f2', 1)]));
  assert.match(get('tracesStatus').textContent, /^0 operations · 2 requests/, 'the next answer replaces the failure');

  // Another view does not refresh the list.
  get('logsTab').listeners.get('click')!();
  assert.equal(time.fireNew(spans(4)), 0);
});

test('the Requests list says when it holds the newest 200 of more requests', () => {
  const { get, receive } = viewer();
  get('traces').listeners.get('click')!();
  const list = Array.from({ length: 200 }, (_, index) => request({ traceId: `t${index}`, spans: 1 }));
  receive(reply(list, { total: 300 }));
  assert.match(get('tracesStatus').textContent, /Newest 200 of 300 requests · 0 with errors/);
  receive(reply(list, { total: 350 }));
  assert.match(get('tracesStatus').textContent, /Newest 200 of 350 requests/, 'the count follows');
  receive(reply(list, { total: 200 }));
  assert.match(get('tracesStatus').textContent, /· 200 requests/, 'nothing is cut once the count matches');
  receive(reply([request({ traceId: 'a' }), request({ traceId: 'b' })]));
  assert.match(get('tracesStatus').textContent, /· 2 requests/, 'a short list is not cut');
});
