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

/** A snapshot of `total` retained logs, none of them on this page, with capture on. */
const logs = (total: number, extra: Record<string, unknown> = {}) => ({
  type: 'snapshot',
  generation: 1,
  newest: total,
  total,
  retained: total,
  discarded: 0,
  bytes: 0,
  maxBytes: 10000,
  truncated: 0,
  events: [],
  columns: [],
  page: 0,
  pages: 1,
  matched: 0,
  captureTerminals: true,
  captureStatus: { state: 'waiting', detail: '', active: 0, failed: 0 },
  ...extra,
});
/** A fresh install's first panel, before anything is captured. */
const fresh = { firstRun: true, snapshot: logs(0), hidden: ['tourHint'] };

test('a first run welcomes in the empty table, offers the tour once logs arrive, and the tour walks the panel', () => {
  const { get, messages, dom, receive, flushFrames } = viewer({}, fresh);
  assert.equal(get('emptyWelcome').hidden, false, 'a fresh install is welcomed, beside the ways in');
  assert.equal(get('welcomeNote').hidden, false);
  assert.equal(get('emptyActions').hidden, false);
  assert.equal(get('tourHint').hidden, true, 'no tour of an empty panel');
  assert.ok(
    messages.some((message) => message.type === 'onboardingSeen' && message.choice === undefined),
    'seen as soon as it shows, so a later window does not welcome again',
  );
  receive(logs(20));
  assert.equal(get('emptyWelcome').hidden, true);
  assert.equal(get('welcomeNote').hidden, true);
  assert.equal(get('tourHint').hidden, false, 'the first logs bring the offer of the tour');
  get('tourHintStart').listeners.get('click')!();
  assert.equal(get('tourHint').hidden, true);
  assert.ok(messages.some((message) => message.type === 'onboardingSeen' && message.choice === 'tour'));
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
  receive(logs(20, { startTour: true }));
  flushFrames();
  assert.equal(dom.body.children.at(-1)!.children.at(-1)!.children[1].textContent, 'Your sources');
});

test('the welcome lasts until the first logs, in a rebuilt panel too, and only then is it done', () => {
  const first = viewer({}, fresh);
  assert.equal(first.savedStates.at(-1)?.welcomeOpen, true);
  // Switching panel tabs rebuilds the view; the host no longer says it is a first run.
  const rebuilt = viewer(first.savedStates.at(-1)!, { snapshot: logs(0), hidden: ['tourHint'] });
  assert.equal(rebuilt.get('emptyWelcome').hidden, false, 'still welcoming, with nothing captured');
  assert.equal(rebuilt.get('tourHint').hidden, true);
  assert.ok(!rebuilt.messages.some((message) => message.type === 'onboardingSeen'), 'seen once, by the first');
  rebuilt.receive(logs(3));
  assert.equal(rebuilt.get('tourHint').hidden, false);
  assert.equal(rebuilt.savedStates.at(-1)?.welcomeOpen, undefined, 'and only once');
  const later = viewer(rebuilt.savedStates.at(-1)!, { snapshot: logs(0) });
  assert.equal(later.get('emptyWelcome').hidden, true);
  // A later window is not welcomed: the host no longer says it is a first run.
  const next = viewer({}, { snapshot: logs(0) });
  assert.equal(next.get('emptyWelcome').hidden, true);
  assert.equal(next.get('emptyActions').hidden, false, 'the ways in stay');
});

test('the first way in taken from the welcome is counted, and Not now leaves the tour in the menu', () => {
  const { get, messages, receive } = viewer({}, fresh);
  get('emptyRunCommand').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.slice(-2))), [
    { type: 'onboardingSeen', choice: 'run' },
    { type: 'emptyAction', action: 'runCommand' },
  ]);
  get('emptyOpenFile').listeners.get('click')!();
  assert.equal(messages.filter((message) => message.choice !== undefined).length, 1, 'only the first');
  receive(logs(5));
  get('tourHintDismiss').listeners.get('click')!();
  assert.equal(get('tourHint').hidden, true);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'onboardingSeen', choice: 'dismissed' });
  const shellDocs = viewer({}, fresh);
  shellDocs.get('emptyShellDocs').listeners.get('click')!();
  assert.ok(!shellDocs.messages.some((message) => message.choice !== undefined), 'How to fix it is not a way in');
});

test('Tab stays inside the tour card', () => {
  const { get, dom } = viewer();
  get('takeTour').listeners.get('click')!();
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
