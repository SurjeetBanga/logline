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

test('the Traces list shows recent requests and opens a waterfall in the inspector beside it', () => {
  const { get, app, dom, receive, messages } = viewer();
  get('traces').listeners.get('click')!();
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('tracesView').hidden, false);
  assert.equal(get('logsView').hidden, true, 'the list replaces the table');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'traces' });
  receive({
    type: 'traces',
    traces: [
      {
        traceId: 'f1',
        name: 'POST /checkout',
        service: 'api',
        services: ['api', 'payments'],
        startMs: 1000,
        durationMs: 120,
        spans: 3,
        logs: 4,
        errors: 1,
      },
      {
        traceId: 'f2',
        name: 'GET /health',
        service: 'api',
        services: ['api'],
        startMs: 900,
        durationMs: 4,
        spans: 1,
        logs: 0,
        errors: 0,
      },
      {
        traceId: 'f3',
        name: 'job started',
        service: 'worker',
        services: ['worker'],
        startMs: 800,
        durationMs: 30,
        spans: 0,
        logs: 2,
        errors: 0,
      },
    ],
  });
  assert.match(get('tracesStatus').textContent, /^3 recent traces · 1 with errors · 1 from logs only/);
  assert.equal(get('tracesStartReceiver').hidden, true);
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.traceId),
    ['f1', 'f2', 'f3'],
  );
  assert.equal(get('tracesRows').children[0].className, 'traces-row trace-error');
  // The rail lists each service with its traces, and the filters.
  const railButton = (key: string) =>
    get('tabRailList')
      .children.map((child) => child.children[0])
      .find((button) => button?.dataset.railKey === key)!;
  assert.equal(get('tabRailTitle').textContent, 'Services');
  assert.equal(railButton('service:api').attributes['aria-pressed'], 'true');
  railButton('service:api').listeners.get('click')!();
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.traceId),
    ['f1', 'f3'],
    'a trace through another service stays',
  );
  railButton('service:api').listeners.get('click')!();
  railButton('errors').listeners.get('click')!();
  assert.deepEqual(
    get('tracesRows').children.map((row) => row.dataset.traceId),
    ['f1'],
  );
  const row = get('tracesRows').children[0];
  get('tracesRows').listeners.get('click')!({ target: { closest: () => row } });
  assert.equal(get('tracesView').hidden, false, 'the list stays beside the waterfall');
  assert.equal(dom.body.dataset.inspector, 'trace');
  assert.equal(get('inspector').hidden, false);
  assert.equal(get('traces').attributes['aria-selected'], 'true', 'a trace belongs to the Traces tab');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 'f1' });
  get('inspectorClose').listeners.get('click')!();
  assert.equal(get('tracesView').hidden, false);
  assert.equal(get('inspector').hidden, true);
  railButton('errors').listeners.get('click')!();
  app.traceView.show('abc');
  assert.equal(get('inspector').hidden, false, 'a trace opened from elsewhere also opens in the Traces tab');
  get('inspectorClose').listeners.get('click')!();
  receive({ type: 'traces', traces: [] });
  assert.match(get('tracesStatus').textContent, /No traces yet. Start the OpenTelemetry receiver/);
  assert.equal(get('tracesStartReceiver').hidden, false);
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
  assert.equal(get('tracesStartReceiver').hidden, true, 'a running receiver is not offered again');
  assert.match(get('tracesStatus').textContent, /listening on http:\/\/127\.0\.0\.1:4318/);
});

const LONG_TRACE = 'abcdef0123456789';

test('a trace opens beside the Traces list from every place that names one', () => {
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
    assert.equal(get('inspectorTitle').textContent, 'Trace abcdef01…6789', name);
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
  assert.equal(get('inspectorTitle').textContent, 'Trace f2');
  assert.equal(row.classList.contains('selected'), true);
  assert.deepEqual(sent(messages).at(-1), { type: 'trace', traceId: 'f2' });
  // Choosing another trace replaces it.
  const first = get('tracesRows').children[0];
  get('tracesRows').listeners.get('click')!({ target: { closest: () => first } });
  assert.equal(get('inspectorTitle').textContent, 'Trace f1');
  assert.equal(first.classList.contains('selected'), true);
  assert.equal(row.classList.contains('selected'), false);
  assert.equal(app.views.active(), 'traces');
  receive(traceReply('f2'));
  assert.equal(get('traceRows').children.length, 0, 'the reply for the replaced trace is ignored');
  receive(traceReply('f1'));
  assert.equal(get('traceRows').children.length, 1);
});

test('the Traces list loads again when spans arrive, keeps its rows when nothing changed, and reports a failure', () => {
  const { get, receive, messages, runtime, timers } = viewer();
  const time = clock(runtime, timers);
  const trace = (traceId: string, errors = 0) => ({
    traceId,
    name: `GET /${traceId}`,
    service: 'api',
    services: ['api'],
    startMs: 1000,
    durationMs: 10,
    spans: 1,
    logs: 0,
    errors,
  });
  const requests = () => messages.filter((message) => message.type === 'traces').length;
  get('traces').listeners.get('click')!();
  receive({ type: 'traces', traces: [trace('f1'), trace('f2')] });
  const rows = get('tracesRows').children;
  const spans = (tracesRevision: number) => () => receive({ ...railSnapshot, tracesRevision });
  assert.equal(time.fireNew(spans(0)), 0, 'nothing changed');
  assert.equal(time.fireNew(spans(1)), 1);
  assert.equal(time.delays.at(-1), 5000);
  assert.equal(requests(), 2, 'a changed revision asks for the list again');
  receive({ type: 'traces', traces: [trace('f1'), trace('f2')] });
  assert.equal(get('tracesRows').children, rows, 'an unchanged list is not drawn again');

  // The row holding focus keeps it through a redraw.
  get('tracesRows').children[1].focus();
  time.fireNew(spans(2));
  receive({ type: 'traces', traces: [trace('f1'), trace('f2', 1)] });
  assert.notEqual(get('tracesRows').children, rows);
  assert.equal(get('tracesRows').children[1].dataset.traceId, 'f2');
  assert.equal(get('tracesRows').children[1].focusCalls.length, 1);

  time.fireNew(spans(3));
  receive({ type: 'viewError', view: 'traces', message: 'store unavailable' });
  assert.equal(get('tracesStatus').textContent, 'Could not load traces: store unavailable');
  receive({ type: 'traces', traces: [trace('f1'), trace('f2', 1)] });
  assert.match(get('tracesStatus').textContent, /^2 recent traces/, 'the next answer replaces the failure');

  // Another view does not refresh the list.
  get('logsTab').listeners.get('click')!();
  assert.equal(time.fireNew(spans(4)), 0);
});

test('the Traces list says when it holds the newest 200 of more traces', () => {
  const { get, receive } = viewer();
  const trace = (index: number) => ({
    traceId: `t${index}`,
    name: `GET /${index}`,
    service: 'api',
    services: ['api'],
    startMs: 1000,
    durationMs: 10,
    spans: 1,
    logs: 0,
    errors: 0,
  });
  get('traces').listeners.get('click')!();
  const list = Array.from({ length: 200 }, (_, index) => trace(index));
  receive({ type: 'traces', traces: list, total: 300 });
  assert.match(get('tracesStatus').textContent, /^Newest 200 of 300 traces · 0 with errors/);
  receive({ type: 'traces', traces: list, total: 350 });
  assert.match(get('tracesStatus').textContent, /^Newest 200 of 350 traces/, 'the count follows');
  receive({ type: 'traces', traces: list, total: 200 });
  assert.match(get('tracesStatus').textContent, /^200 recent traces/, 'nothing is cut once the count matches');
  receive({ type: 'traces', traces: [trace(1), trace(2)] });
  assert.match(get('tracesStatus').textContent, /^2 recent traces/, 'a short list is not cut');
});
