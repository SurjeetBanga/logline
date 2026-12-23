import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTraces, type ComparedCause, type ComparedRow } from '../../core/otel/trace-compare';
import { answering, FAILED, SLOW } from '../../test/ui/trace-data';
import { testSpan } from '../../test/spans';
import { type Element, sent, viewer } from '../../test/webview-harness';
import { changedRows, describeCause } from './trace-compare';

const texts = (element: Element): string =>
  [element.textContent, ...element.children.map(texts)].filter((text) => text.trim()).join(' ');

/** The panel with a trace open beside another; `answer` replies to what it has asked since. */
function openCompare(traceId = SLOW) {
  const panel = viewer({ query: '', levels: undefined, server: '' });
  const { get, app, messages, receive } = panel;
  const answer = answering(() => sent(messages) as { type: string }[], receive);
  get('traces').listeners.get('click')!();
  app.traceView.show(traceId, 'POST /checkout');
  answer();
  get('traceCompareWith').listeners.get('click')!();
  const compare = get('traceCompare');
  const all = (selector: string) => compare.querySelectorAll(selector);
  return {
    ...panel,
    answer,
    compare,
    all,
    click: (target: Element) => compare.listeners.get('click')!({ target }),
    choices: () => all('.compare-with')[0].children.slice(1),
    asked: (type: string) => sent(messages).filter((message) => message.type === type),
  };
}

test('an open trace is compared with the median of its operation, and with others on request', () => {
  const { get, answer, all, choices, asked, click, savedStates } = openCompare();
  assert.equal(get('traceStatus').hidden, true);
  assert.equal(get('traceTable').hidden, true);
  assert.equal(all('.view-status')[0].textContent, 'Loading…');
  assert.equal(savedStates.at(-1)!.traceMode, 'compare');
  assert.deepEqual(asked('panelAction').at(-1), { type: 'panelAction', action: 'compare_traces' });
  answer();
  assert.deepEqual(
    choices().map((button) => [button.textContent, button.getAttribute('aria-pressed')]),
    [
      ['Median, 143 ms', 'true'],
      ['Fastest, 127 ms', 'false'],
      ['Slowest, 467 ms, 4 errors', 'false'],
      ['Another trace…', 'false'],
    ],
  );
  assert.equal(texts(all('.compare-total')[0]), '199 ms slower  342 ms against 143 ms');
  assert.deepEqual(all('.compare-causes')[0].children.map(texts), [
    '+118 ms orders: POST 62 ms, now 180 ms',
    '+72 ms orders: SELECT items 3 calls, now 12',
    '+9 ms orders: POST /orders its own work, 10 ms, now 19 ms',
  ]);
  const rows = () => all('.span-table')[0].children[1].children.map((row) => row.children.map(texts));
  assert.equal(rows().length, 6);
  assert.deepEqual(rows()[3], ['SELECT items orders', '24 ms in 3 calls', '96 ms in 12 calls', '+72 ms']);
  const toggle = () => all('.link-button').at(-1)!;
  assert.equal(toggle().textContent, 'Show 4 unchanged operations');
  toggle().listeners.get('click')!();
  assert.equal(rows().length, 10);
  assert.equal(rows()[3][3], 'None');
  assert.equal(toggle().textContent, 'Hide 4 unchanged operations');

  click(choices()[2]);
  assert.deepEqual(asked('compareTraces').at(-1), { type: 'compareTraces', a: FAILED, b: SLOW });
  assert.equal(all('.span-table').length, 0, 'the last comparison is not left under the new choice');
  answer();
  assert.match(texts(all('.compare-total')[0]), /^125 ms faster/);
  assert.ok(all('.faster').length);
  assert.match(texts(all('.span-table')[0]), /Not called/);
  const count = asked('compareTraces').length;
  click(choices()[2]);
  assert.equal(asked('compareTraces').length, count, 'the trace it is compared with already');
});

test('another trace is chosen from the listed requests, those of the same operation first', () => {
  const { answer, all, choices, asked, click, compare, dom } = openCompare();
  answer();
  const list = all('.compare-others')[0];
  assert.equal(list.hidden, true);
  click(choices()[3]);
  assert.equal(list.hidden, false);
  assert.equal(choices()[3].getAttribute('aria-expanded'), 'true');
  answer();
  const others = list.children.map((item) => item.children[0]);
  assert.match(others[0].textContent, /^Previous, .*143 ms$/);
  assert.ok(others[1].textContent.startsWith('POST /checkout'));
  assert.ok(others.at(-1)!.textContent.startsWith('GET /search') || others.at(-1)!.textContent.startsWith('import'));
  assert.ok(!others.some((button) => button.dataset.compare === SLOW), 'not with itself');

  compare.listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} });
  assert.equal(list.hidden, true);
  assert.equal(dom.activeElement, choices()[3]);
  click(choices()[3]);
  answer();
  const odd = list.children.map((item) => item.children[0]).find((button) => button.dataset.compare === 'odd')!;
  click(odd);
  assert.equal(list.hidden, true);
  assert.equal(asked('compareTraces').at(-1).a, 'odd');
  answer();
  assert.match(all('.compare-note')[0].textContent, /^These traces have little in common/);
  assert.equal(choices()[3].getAttribute('aria-pressed'), 'true', 'none of the suggested ones is chosen');
});

test('a trace with no other of its operation offers the listed ones, and failures are said here', () => {
  const { answer, all, receive, compare } = openCompare('odd');
  answer();
  assert.equal(
    all('.view-status')[0].textContent,
    'No other trace of this operation is retained. Choose another trace to compare it with.',
  );
  assert.equal(all('.compare-others')[0].hidden, false);
  assert.ok(all('.compare-others')[0].children.length > 5);
  for (const view of ['compareCandidates', 'compareTraces']) {
    receive({ type: 'viewError', view, traceId: 'another', message: 'no' });
    receive({ type: 'viewError', view, traceId: 'odd', message: `${view} failed` });
    assert.equal(all('.view-status')[0].textContent, `Could not compare: ${view} failed`);
  }
  receive({ type: 'traces', operations: [], operationTotal: 0, requests: [], total: 0, withSpans: 0 });
  assert.match(texts(compare), /No other request with spans is listed\./);
});

test('answers to an earlier choice, or for a trace no longer open, are dropped', () => {
  const { answer, all, receive, get, app, compare, asked } = openCompare();
  receive({ type: 'compareCandidates', traceId: 'other', total: 0, candidates: [] });
  assert.equal(all('.view-status')[0].textContent, 'Loading…');
  const side = (id: string) => ({ traceId: id, spans: [testSpan('a', 'web', 'GET /', [0, 10], { trace: id })] });
  receive({ type: 'compareTraces', comparison: compareTraces(side('x'), side(SLOW)) });
  assert.equal(all('.compare-total').length, 0);
  answer();
  const total = all('.compare-total')[0];
  // The trace grew: its suggestions and its comparison are asked for again, and unchanged they are left alone.
  const { trace } = answeredTrace(SLOW);
  receive({ type: 'trace', trace: { ...trace, durationMs: 9 } });
  assert.equal(asked('compareTraces').length, 2);
  answer();
  assert.equal(all('.compare-total')[0], total);
  get('inspectorClose').listeners.get('click')!();
  assert.equal(compare.hidden, true);
  assert.equal(all('.compare-total').length, 0);
  app.traceView.show(FAILED);
  assert.equal(compare.hidden, false);
});

/** What the host says of a trace, to change and send again. */
function answeredTrace(traceId: string) {
  let reply: Record<string, any> = {};
  answering(
    () => [{ type: 'trace', traceId }],
    (message) => (reply = message),
  )();
  return reply as { trace: Record<string, unknown> };
}

const side = (durationMs: number, selfMs = durationMs, count = 1) => ({
  count,
  durationMs,
  selfMs,
  errors: 0,
  spanId: 's',
  offsetMs: 0,
});
const row = (fields: Partial<ComparedRow>): ComparedRow => ({
  depth: 0,
  service: 'api',
  name: 'GET',
  in: 'both',
  a: side(10),
  b: side(10),
  durationDeltaMs: 0,
  selfDeltaMs: 0,
  ...fields,
});

test('each kind of cause has its own words', () => {
  const cause = (kind: ComparedCause['kind'], countA = 1, countB = 1) => ({ kind, countA, countB, deltaMs: 1 });
  assert.equal(describeCause(cause('gap'), undefined), 'time in which no span ran');
  assert.equal(describeCause(cause('added', 0, 2), undefined), 'only in this trace, 2 calls');
  assert.equal(describeCause(cause('removed', 1, 0), undefined), 'not in this trace, 1 call in the other');
  assert.equal(describeCause(cause('fewerCalls', 12, 3), undefined), '12 calls, now 3');
  assert.equal(describeCause(cause('faster', 3, 3), row({ b: side(4, 4, 3) })), '10 ms, now 4 ms in 3 calls');
  assert.equal(describeCause(cause('slower'), undefined), 'slower');
});

test('small changes are folded away, but not the rows above a changed one', () => {
  const label = { traceId: 't', durationMs: 1000, services: [], spans: 1, errors: 0 };
  const rows = [
    row({}),
    row({ depth: 1, durationDeltaMs: 5 }),
    row({ depth: 2, durationDeltaMs: 400 }),
    row({ depth: 1, durationDeltaMs: 9 }),
    row({ depth: 1, in: 'b', a: undefined }),
  ];
  const compared = {
    a: label,
    b: label,
    durationDeltaMs: 0,
    rows,
    omitted: { rows: 0, spans: 0 },
    causes: [],
    otherMs: 0,
    common: { share: 1, sameOperation: true, alike: true },
  };
  const { shown, exact } = changedRows(compared);
  assert.deepEqual(
    rows.map((entry) => shown.has(entry)),
    [true, true, true, false, true],
  );
  assert.equal(exact, false, 'one that is folded away did change a little');
  assert.equal(changedRows({ ...compared, rows: [row({}), row({ in: 'a' })] }).exact, true);
});
