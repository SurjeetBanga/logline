import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer } from '../test/webview-harness';

test('the guide points at a control, opening its menu first, or at its fallback while it is hidden', () => {
  const { get, receive, flushFrames } = viewer();
  get('actionsMenu').append(get('manage'));
  get('actionsMenu').hidden = true;
  const snapshot = (reveal: Record<string, string>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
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
      reveal,
    });
  snapshot({ target: 'manage' });
  flushFrames();
  assert.equal(get('actionsMenu').hidden, false, 'the menu holding it opens');
  assert.ok(get('manage').classList.contains('reveal-pulse'));
  get('connectionRun').hidden = true;
  snapshot({ target: 'connectionRun', fallback: 'sourceRail' });
  flushFrames();
  assert.equal(get('connectionRun').classList.contains('reveal-pulse'), false);
  assert.ok(get('sourceRail').classList.contains('reveal-pulse'), 'the rail is shown while no connection is selected');
});

test('a first run welcomes, and the tour walks the panel with Next, Back, and Skip', () => {
  const { get, messages, dom, receive, flushFrames } = viewer({}, { firstRun: true });
  assert.equal(get('welcomeDialog').open, true, 'a fresh install is welcomed');
  assert.ok(
    messages.some((message) => message.type === 'onboardingSeen' && message.choice === undefined),
    'seen as soon as it opens, so a rebuilt panel does not open it again',
  );
  get('welcomeTour').listeners.get('click')!();
  assert.equal(get('welcomeDialog').open, false);
  assert.equal(messages.at(-1)?.type, 'onboardingSeen', 'the welcome shows once');
  assert.equal(messages.at(-1)?.choice, 'tour', 'and says which option was chosen');
  const layer = dom.body.children.at(-1)!;
  const card = () => layer.children.at(-1)!;
  const title = () => card().children[1].textContent;
  const buttons = () => card().querySelectorAll('.tour-primary').concat(card().querySelectorAll('.tour-secondary'));
  assert.equal(title(), 'Your sources');
  assert.equal(card().children[0].children[0].textContent, '1 of 7');
  assert.equal(layer.children[0].className, 'tour-spotlight', 'the stop spotlights its control');
  buttons()[0].listeners.get('click')!();
  assert.equal(title(), 'Production, next to local');
  card().querySelectorAll('.tour-secondary')[0].listeners.get('click')!();
  assert.equal(title(), 'Your sources', 'Back returns to the previous stop');
  for (let step = 0; step < 7; step++) card().querySelectorAll('.tour-primary')[0].listeners.get('click')!();
  assert.equal(card().children[0].textContent, 'You’re set');
  card().querySelectorAll('.tour-primary')[0].listeners.get('click')!();
  assert.equal(layer.children.length, 0, 'Done ends the tour');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'tourEnded', finished: true });

  // The tour starts again from the menu, a snapshot (the Command Palette or the guide), and ends with Escape.
  get('takeTour').listeners.get('click')!();
  assert.equal(dom.body.children.at(-1)!.children.at(-1)!.children[1].textContent, 'Your sources');
  dom.listeners.get('keydown')!({ key: 'Escape', preventDefault() {} });
  assert.equal(dom.body.children.at(-1)!.children.length, 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify(messages.at(-1))),
    { type: 'tourEnded', finished: false },
    'Escape skips it',
  );
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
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
    startTour: true,
  });
  flushFrames();
  assert.equal(dom.body.children.at(-1)!.children.at(-1)!.children[1].textContent, 'Your sources');
});

test('a welcome left open shows once: the rebuilt panel points to the tour instead', () => {
  const first = viewer({}, { firstRun: true });
  assert.equal(first.get('welcomeDialog').open, true);
  assert.equal(first.savedStates.at(-1)?.welcomeOpen, true);
  // Switching panel tabs rebuilds the view; the host no longer says it is a first run.
  const rebuilt = viewer(first.savedStates.at(-1)!);
  assert.equal(rebuilt.get('welcomeDialog').open, false);
  assert.equal(rebuilt.get('tourHint').hidden, false);
  assert.ok(rebuilt.messages.some((message) => message.type === 'onboardingSeen' && message.choice === 'dismissed'));
  assert.equal(rebuilt.savedStates.at(-1)?.welcomeOpen, undefined, 'and only once');
  // An answered welcome leaves nothing behind.
  const answered = viewer({}, { firstRun: true });
  answered.get('welcomeTour').listeners.get('click')!();
  assert.equal(answered.savedStates.at(-1)?.welcomeOpen, undefined);
});

test('exploring alone leaves a hint about the tour, and a later window is not welcomed', () => {
  const first = viewer({}, { firstRun: true });
  first.get('welcomeExplore').listeners.get('click')!();
  assert.equal(first.messages.at(-1)?.type, 'onboardingSeen');
  assert.equal(first.get('tourHint').hidden, false);
  first.get('tourHintDismiss').listeners.get('click')!();
  assert.equal(first.get('tourHint').hidden, true);
  const quick = viewer({}, { firstRun: true });
  quick.get('welcomeCapture').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(quick.messages.at(-1))), { type: 'toggleTerminalCapture', enabled: true });
  assert.equal(viewer().get('welcomeDialog').open, false);
});

test('Tab stays inside the tour card', () => {
  const { get, dom } = viewer({}, { firstRun: true });
  get('welcomeTour').listeners.get('click')!();
  const card = dom.body.children.at(-1)!.children.at(-1)!;
  const skip = card.querySelectorAll('.tour-skip')[0];
  const next = card.querySelectorAll('.tour-primary')[0];
  const press = (shiftKey: boolean) => {
    let prevented = false;
    dom.listeners.get('keydown')!({ key: 'Tab', shiftKey, preventDefault: () => (prevented = true) });
    assert.equal(prevented, true);
  };
  assert.equal(dom.activeElement, next);
  press(false);
  assert.equal(dom.activeElement, skip, 'past the last button comes the first');
  press(true);
  assert.equal(dom.activeElement, next, 'before the first button comes the last');
});
