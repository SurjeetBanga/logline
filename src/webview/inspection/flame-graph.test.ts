import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FlameFrame } from '../../core/otel/flame-graph';
import { answer as reply, answering, FAILED, SLOW } from '../../test/ui/trace-data';
import { clock, type Element, sent, viewer } from '../../test/webview-harness';
import { axisTicks, describeFrame, nextFrame } from './flame-graph';

const texts = (element: Element): string =>
  [element.textContent, ...element.children.map(texts)].filter(Boolean).join(' ');

/** The panel with a trace open as a flame graph; `answer` replies to what it has asked since. */
function openFlame(traceId = SLOW, saved: Record<string, unknown> = { traceMode: 'flame' }) {
  const panel = viewer(saved, { hidden: ['traceFlame', 'traceCompare'] });
  const { get, app, messages, receive } = panel;
  const answer = answering(() => sent(messages) as { type: string }[], receive);
  app.traceView.show(traceId, 'POST /checkout');
  const flame = get('traceFlame');
  const all = (selector: string) => flame.querySelectorAll(selector);
  const chart = all('.flame-chart')[0];
  return {
    ...panel,
    answer,
    all,
    chart,
    details: all('.flame-details')[0],
    status: all('.view-status')[0],
    frame: (id: string) => all('.flame-frame').find((frame) => frame.dataset.spanId === id)!,
    click: (target: Element) => chart.listeners.get('click')!({ target }),
    key: (target: Element, key: string) =>
      chart.listeners.get('keydown')!({ key, target, preventDefault() {}, stopPropagation() {} }),
    asked: (type: string) => sent(messages).filter((message) => message.type === type),
  };
}

test('the Flame graph button shows the open trace as frames, and the next trace opens that way', () => {
  const { get, answer, all, frame, asked, savedStates, app, click } = openFlame(SLOW, {});
  answer();
  assert.equal(get('traceFlame').hidden, true);
  assert.equal(asked('flameGraph').length, 0, 'nothing is asked for a view that is not shown');
  get('traceFlameGraph').listeners.get('click')!();
  assert.equal(get('traceTable').hidden, true);
  assert.equal(get('traceHotspots').hidden, true);
  assert.equal(get('traceFlameGraph').getAttribute('aria-pressed'), 'true');
  assert.equal(get('traceWaterfall').getAttribute('aria-pressed'), 'false');
  assert.equal(savedStates.at(-1)!.traceMode, 'flame');
  assert.deepEqual(asked('panelAction').at(-1), { type: 'panelAction', action: 'flame_graph' });
  answer();
  assert.equal(get('traceStatus').textContent, '3 services · 21 spans · 342 ms · no errors · 0 logs');
  assert.equal(all('.flame-frame').length, 21);
  assert.deepEqual(
    all('.flame-axis')[0].children.map((tick) => tick.textContent),
    ['0', '100 ms', '200 ms', '300 ms'],
  );
  assert.deepEqual(
    all('.flame-service').map((entry) => entry.children[1].textContent),
    ['mailer', 'orders', 'web'],
  );
  const card = frame('6-16');
  assert.equal(card.textContent, 'charge card 182 ms');
  assert.equal(card.getAttribute('aria-level'), '4');
  assert.equal(card.style.top, '75px');
  // The write beside the charge started while it ran, so it has a row of its own.
  assert.equal(frame('6-18').getAttribute('aria-level'), '4');
  assert.notEqual(frame('6-18').style.top, card.style.top);

  click(card);
  app.traceView.show(FAILED);
  assert.equal(asked('flameGraph').at(-1).traceId, FAILED);
  answer();
  assert.equal(all('.flame-frame').length, 10);
  assert.match(frame('3-0').textContent, /^⚠ POST \/checkout/);
  assert.equal(all('.flame-details')[0].hidden, true, 'the last trace’s span is not open in this one');
  assert.equal(asked('panelAction').length, 1, 'counted when chosen, not for each trace');
});

test('a frame opens the span’s details as the waterfall does, and leads to it there', () => {
  const { get, answer, frame, click, details, asked, messages, app, dom } = openFlame();
  answer();
  click(frame('6-17'));
  assert.deepEqual(sent(messages).at(-1), { type: 'span', traceId: SLOW, spanId: '6-17' });
  assert.equal(details.hidden, false);
  assert.match(texts(details), /^POST orders · 180 ms, 180 ms of it its own · starts at \+115 ms .*Loading…$/);
  assert.equal(frame('6-17').getAttribute('aria-selected'), 'true');
  answer();
  assert.match(texts(details), /orders · client · 180 ms.* url\.full https:\/\/api\.stripe\.com\/v1\/charges/);

  const act = (action: string) => {
    const button = details
      .querySelectorAll('.trace-detail-actions')[0]
      .children.find((item) => item.dataset.spanAction === action)!;
    get('traceFlame').listeners.get('click')!({ target: button });
  };
  act('copyId');
  assert.deepEqual(asked('copySpan').at(-1), { type: 'copySpan', traceId: SLOW, spanId: '6-17', whole: false });
  act('waterfall');
  assert.equal(get('traceFlame').hidden, true);
  assert.equal(get('traceTable').hidden, false);
  const row = get('traceRows')
    .querySelectorAll('.trace-span')
    .find((item) => item.dataset.spanId === '6-17')!;
  assert.ok(row.classList.contains('selected') && row.classList.contains('trace-flash'));
  assert.equal(dom.activeElement, row);

  // Back in the flame graph the same span is open.
  get('traceFlameGraph').listeners.get('click')!();
  answer();
  assert.equal(frame('6-17').getAttribute('aria-selected'), 'true');
  act('logs');
  assert.equal(app.search.query(), `traceId:${SLOW} spanId:6-17`);
});

test('choosing a frame again, or Escape, closes its details and keeps the focus', () => {
  const { get, answer, frame, click, details, key, dom, chart } = openFlame();
  answer();
  key(frame('6-16'), 'Enter');
  assert.equal(details.hidden, false);
  key(frame('6-16'), ' ');
  assert.equal(details.hidden, true);
  click(frame('6-16'));
  let stopped = 0;
  const escape = () => get('traceFlame').listeners.get('keydown')!({ key: 'Escape', stopPropagation: () => stopped++ });
  escape();
  assert.equal(details.hidden, true);
  assert.equal(dom.activeElement, frame('6-16'));
  escape();
  assert.equal(stopped, 1, 'then it is the inspector’s');
  key(frame('6-0'), 'ArrowDown');
  assert.equal(dom.activeElement, frame('6-1'));
  assert.equal(frame('6-1').tabIndex, 0);
  assert.equal(frame('6-0').tabIndex, -1);
  key(frame('6-1'), 'a');
  assert.equal(dom.activeElement, frame('6-1'));
  chart.listeners.get('click')!({ target: { closest: () => undefined } });
});

test('merged, moved, failed, and orphaned frames are marked and explained', () => {
  const { answer, all, click, details, asked, key } = openFlame('odd');
  answer();
  const marked = (name: string) => all(`.flame-frame.${name}`);
  assert.equal(marked('merged').length, 1);
  assert.equal(marked('shifted').length, 1);
  assert.equal(marked('orphan').length, 1);
  assert.equal(marked('failed').length, 1);
  assert.equal(
    all('.flame-notes')[0].textContent,
    'Hatched: 40 spans too short to draw apart, merged. Dashed edge: 1 span moved to fit inside its caller. Dotted edge: 1 span whose caller was not received.',
  );
  click(marked('shifted')[0]);
  assert.match(texts(details), /Moved 60 ms later, to fit inside its caller: their clocks disagree\./);
  // A merged frame has no span to ask for.
  const spans = asked('span').length;
  click(marked('merged')[0]);
  assert.equal(asked('span').length, spans);
  assert.match(texts(details), /^40 short spans of read cache .*too short to draw apart/);
  assert.equal(marked('merged')[0].getAttribute('aria-selected'), 'true');
  key(marked('merged')[0], 'Enter');
  assert.equal(details.hidden, true);
  click(marked('merged')[0]);
  click(marked('orphan')[0]);
  assert.match(texts(details), /^write audit entry Its caller was not received/);
});

test('an open flame graph follows its trace, and drops answers it did not ask for', () => {
  const { answer, all, app, receive, status, asked, frame, click, details, runtime, timers } = openFlame();
  const time = clock(runtime, timers);
  receive({ type: 'flameGraph', graph: { traceId: 'other', frames: [] } });
  assert.equal(status.textContent, 'Loading…');
  receive({ type: 'viewError', view: 'flameGraph', traceId: 'other', message: 'no' });
  assert.equal(status.textContent, 'Loading…');
  receive({ type: 'viewError', view: 'flameGraph', traceId: SLOW, message: 'boom' });
  assert.equal(status.textContent, 'Could not load the flame graph: boom');
  answer();
  assert.equal(status.hidden, true);
  click(frame('6-0'));
  answer();
  const first = all('.flame-frame')[0];
  time.fireNew(() => app.traceView.update('later:1'));
  answer();
  assert.equal(asked('flameGraph').length, 1, 'an unchanged trace is not asked for again');
  const changed = JSON.parse(JSON.stringify(reply({ type: 'trace', traceId: SLOW })));
  receive({ ...changed, trace: { ...changed.trace, durationMs: 999 } });
  assert.equal(asked('flameGraph').length, 2);
  answer();
  assert.equal(all('.flame-frame')[0], first, 'the same graph is left alone');
  receive({
    type: 'flameGraph',
    graph: { traceId: SLOW, frames: [], services: [], rows: 0, durationMs: 0, merged: 0, shifted: 0, orphans: 0 },
  });
  assert.equal(status.textContent, 'No spans are retained for this trace.');
  assert.equal(details.hidden, true);
});

test('a request known only from its logs is not offered what it cannot show', () => {
  const { get, app, receive, asked, messages } = openFlame('abc', { traceMode: 'compare' });
  assert.equal(asked('compareCandidates').length, 1);
  receive({
    type: 'trace',
    trace: { traceId: 'abc', spans: [], logs: [], services: [], durationMs: 0, errors: 0, omitted: 0, hotspots: [] },
  });
  assert.equal(get('traceFlameGraph').hidden, true);
  assert.equal(get('traceCompareWith').hidden, true);
  assert.equal(get('traceCompare').hidden, true);
  assert.equal(get('traceTimeline').getAttribute('aria-pressed'), 'true');
  assert.equal(get('traceTable').hidden, false);
  const count = messages.length;
  app.traceView.showRequest('req-1');
  assert.deepEqual(
    sent(messages.slice(count)).map(({ type }) => type),
    ['trace'],
  );
  assert.equal(get('traceFlameGraph').hidden, true);
  // The next trace with spans opens as chosen before.
  app.traceView.show(SLOW);
  assert.equal(get('traceCompare').hidden, false);
  assert.equal(get('traceFlameGraph').hidden, false);
});

const frame = (fields: Partial<FlameFrame>): FlameFrame => ({
  spanId: 'x',
  name: 'GET /x',
  service: 'api',
  depth: 0,
  row: 0,
  start: 0,
  width: 1,
  offsetMs: 0,
  durationMs: 10,
  selfMs: 4,
  error: false,
  ...fields,
});

test('ticks fall on round times and leave the last label room', () => {
  assert.deepEqual(axisTicks(342), [0, 100, 200, 300]);
  assert.deepEqual(axisTicks(0), [0]);
  assert.deepEqual(axisTicks(8), [0, 2, 4, 6]);
  assert.deepEqual(axisTicks(1000), [0, 500]);
  for (const total of [0.03, 7, 99, 1234, 60_000, 1e7]) {
    const ticks = axisTicks(total);
    assert.ok(ticks.length >= 2 && ticks.length <= 5, `${total}: ${ticks.join()}`);
    assert.ok(ticks.at(-1)! <= total * 0.94);
  }
});

test('a frame in words says how it differs from the others', () => {
  assert.equal(describeFrame(frame({})), 'GET /x 10 ms, api, 4 ms of it its own, starts at +0.00 ms');
  assert.equal(
    describeFrame(frame({ error: true, orphan: true, shiftedMs: -3 })),
    'GET /x 10 ms, api, 4 ms of it its own, starts at +0.00 ms, failed, moved 3 ms to fit inside its caller, its caller was not received',
  );
  assert.match(
    describeFrame(frame({ spanId: undefined, name: undefined, service: undefined, merged: { spans: 3, errors: 2 } })),
    /^3 short spans 10 ms, .* 2 failed$/,
  );
});

test('arrow keys go to a caller, a first call, and along the calls as deep', () => {
  const frames = [
    frame({}),
    frame({ depth: 1, row: 1, offsetMs: 0 }),
    frame({ depth: 2, row: 2, offsetMs: 1 }),
    frame({ depth: 1, row: 3, offsetMs: 2 }),
    frame({ depth: 2, row: 4, offsetMs: 3 }),
  ];
  const go = (index: number, key: string) => nextFrame(frames, index, key);
  assert.equal(go(0, 'ArrowDown'), 1);
  assert.equal(go(2, 'ArrowDown'), undefined);
  assert.equal(go(4, 'ArrowUp'), 3);
  assert.equal(go(3, 'ArrowUp'), 0);
  assert.equal(go(0, 'ArrowUp'), undefined);
  assert.equal(go(1, 'ArrowRight'), 3, 'a call that ran beside it, drawn two rows down');
  assert.equal(go(4, 'ArrowLeft'), 2);
  assert.equal(go(4, 'ArrowRight'), undefined);
  assert.deepEqual([go(3, 'Home'), go(0, 'End'), go(0, 'q')], [0, 4, undefined]);
});
