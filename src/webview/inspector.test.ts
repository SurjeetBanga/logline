import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clickOn,
  eventRow,
  rowButton,
  viewer,
  traceReply,
  aiCallsReply,
  aiCallReply,
  sent,
} from '../test/webview-harness';

test('clicking a row opens the event in the inspector with its message, meta, details, and the one-time tip', () => {
  const { get, app, dom, messages, savedStates } = viewer();
  assert.equal(get('inspector').hidden, false, 'the fake page starts with it visible; opening keeps it shown');
  get('inspector').hidden = true;
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(app.state.selected, 42);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'details', id: 42 });
  assert.equal(get('inspector').hidden, false);
  assert.equal(dom.body.dataset.inspector, 'event');
  assert.equal(get('inspectorTitle').textContent, 'timeout');
  assert.match(get('inspectorMeta').textContent, /^ERROR · .+ · stderr$/);
  assert.equal(get('inspectorMeta').hidden, false);
  const [details, hint] = get('inspectorBody').children;
  assert.equal(details.classList.contains('event-details'), true);
  assert.equal(details.querySelector('.context-button')?.dataset.id, '42', 'Surrounding logs leads the actions');
  assert.equal(get('logs').querySelector('.detail-row'), undefined, 'nothing opens inside the table');
  assert.equal(hint.classList.contains('detail-hint'), true);
  assert.equal(hint.children.length, 2, 'the tip text and its Got it button');
  const dismiss = hint.querySelector('.dismiss-hint')!;
  assert.equal(dismiss.textContent, 'Got it');
  get('inspectorBody').listeners.get('click')!(clickOn('.dismiss-hint', dismiss));
  assert.equal(app.state.cellHintDismissed, true);
  assert.equal(savedStates.at(-1)?.cellHintDismissed, true);
  // Once dismissed the tip is not offered again.
  get('inspectorClose').listeners.get('click')!();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(get('inspectorBody').querySelector('.detail-hint'), undefined);
  assert.equal(viewer({ cellHintDismissed: true }).get('inspectorBody').querySelector('.detail-hint'), undefined);
});

test('the inspector closes by the same row, its close button, Escape, Clear logs, or another tab', () => {
  const routes: [string, (t: ReturnType<typeof viewer>) => void][] = [
    ['the same row', ({ get }) => get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)))],
    ['the close button', ({ get }) => get('inspectorClose').listeners.get('click')!()],
    [
      'Escape in the inspector',
      ({ get }) => get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} }),
    ],
    [
      'Escape on the row',
      ({ get }) =>
        get('logs').listeners.get('keydown')!({ key: 'Escape', target: rowButton(get, 42), preventDefault() {} }),
    ],
    [
      'Escape on a cell of a row',
      ({ get }) =>
        get('logs').listeners.get('keydown')!({
          key: 'Escape',
          target: eventRow(get, 42).children[0],
          preventDefault() {},
        }),
    ],
    ['Clear logs', ({ get }) => get('clear').listeners.get('click')!()],
    ['another tab', ({ get }) => get('analyze').listeners.get('click')!()],
  ];
  for (const [name, close] of routes) {
    const t = viewer();
    const { get, app, dom } = t;
    get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
    assert.equal(get('inspector').hidden, false, name);
    assert.equal(dom.body.dataset.inspector, 'event', name);
    close(t);
    assert.equal(get('inspector').hidden, true, name);
    assert.equal(dom.body.dataset.inspector, undefined, name);
    assert.equal(app.state.selected, undefined, name);
    if (name !== 'Clear logs' && name !== 'another tab')
      assert.equal(eventRow(get, 42).classList.contains('selected'), false, name);
  }
});

test('closing the inspector with focus inside it returns focus to the event’s row', () => {
  const { get, dom } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  get('inspector').append(get('inspectorClose'));
  get('inspectorClose').focus();
  get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} });
  assert.equal(get('inspector').hidden, true);
  assert.equal(dom.activeElement, rowButton(get, 42));
});

test('Escape elsewhere in the table leaves the inspector open', () => {
  const { get, app } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  let prevented = false;
  get('logs').listeners.get('keydown')!({
    key: 'Escape',
    target: { closest: () => undefined },
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(app.state.selected, 42);
  assert.equal(get('inspector').hidden, false);
});

test('the inspector shows one thing: leaving a tab closes its selection, and another kind replaces it', () => {
  const t = viewer({}, { snapshot: { aiCalls: { calls: 3, revision: 1 } } });
  const { get, app, dom, receive, messages } = t;
  const kind = () => dom.body.dataset.inspector;
  // Leaving Logs closes an open event.
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(kind(), 'event');
  get('traces').listeners.get('click')!();
  assert.equal(kind(), undefined);
  assert.equal(app.state.selected, undefined);
  // Leaving Traces closes an open trace.
  app.traceView.show('abc');
  assert.equal(kind(), 'trace');
  get('aiCalls').listeners.get('click')!();
  assert.equal(kind(), undefined);
  receive(aiCallsReply());
  // Leaving AI calls closes an open call.
  get('aiCallRows').listeners.get('click')!({ target: get('aiCallRows').children[0] });
  assert.equal(kind(), 'aiCall');
  get('logsTab').listeners.get('click')!();
  assert.equal(kind(), undefined);
  // A trace opened from an open call replaces it, and the reverse.
  get('aiCalls').listeners.get('click')!();
  get('aiCallRows').listeners.get('click')!({ target: get('aiCallRows').children[0] });
  receive(aiCallReply('s3', ['s3']));
  get('aiCallTrace').listeners.get('click')!();
  assert.equal(kind(), 'trace');
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('inspectorBody').children[0], get('traceView'));
  assert.equal(get('aiCallTranscript').children.length, 0, 'the call is forgotten');
  receive({
    type: 'trace',
    trace: {
      ...traceReply('t1').trace,
      spans: [
        {
          ...traceReply('t1').trace.spans[0],
          spanId: 's3',
          genAi: { kind: 'model', label: 'gpt-4o', inputTokens: 1, outputTokens: 1 },
        },
      ],
    },
  });
  const chip = get('traceRows').children[0].children[0].children[0].children[1];
  get('traceRows').listeners.get('click')!({ target: chip });
  assert.equal(kind(), 'aiCall');
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(get('inspectorBody').children[0], get('aiCallView'));
  assert.equal(get('traceRows').children.length, 0, 'the trace is forgotten');
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's3' });
});

test('the inspector says which format an event was read with, above its details', () => {
  const { get, receive } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  receive({ type: 'details', id: 42, target: 'main', text: 'GET /orders 500', exceptions: [], format: 'Access log' });
  const [first] = get('inspectorBody').children;
  assert.equal(first.classList.contains('detail-format'), true);
  assert.equal(first.textContent, 'Parsed as Access log');
  receive({ type: 'details', id: 42, target: 'main', text: '{}', exceptions: [] });
  assert.equal(get('inspectorBody').querySelector('.detail-format'), undefined, 'none for an event of no format');
});
