import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer } from '../test/webview-harness';

test('the rail is resized by dragging its edge or with the arrow keys, and the width is kept', () => {
  const { get, dom, savedStates } = viewer();
  const handle = get('railResizer');
  assert.equal(handle.attributes['aria-valuenow'], '236');
  handle.listeners.get('pointerdown')!({ clientX: 236, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 336 });
  assert.equal(dom.body.style['--rail-width'], '336px');
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.railWidth, 336);
  // Never narrower than the minimum, nor so wide the table has no room.
  handle.listeners.get('pointerdown')!({ clientX: 0, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: -900 });
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.railWidth, 160);
  get('tabRailResizer').listeners.get('keydown')!({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(savedStates.at(-1)?.railWidth, 176);
  handle.listeners.get('dblclick')!();
  assert.equal(savedStates.at(-1)?.railWidth, undefined);
  assert.equal(dom.body.style['--rail-width'], undefined);

  const restored = viewer({ railWidth: 2000 });
  assert.equal(restored.dom.body.style['--rail-width'], '560px', 'a saved width is fitted to the panel');
});

test('the inspector width is set by dragging its left edge or with the arrow keys, and is kept', () => {
  const { get, dom, savedStates } = viewer({}, { hidden: ['inspector'] });
  const handle = get('inspectorResizer');
  assert.equal(handle.attributes['aria-valuenow'], '440', 'a hidden inspector reports the default');
  assert.equal(handle.attributes['aria-valuemin'], '280');
  assert.equal(handle.attributes['aria-valuemax'], '680', 'the list beside it keeps 320px of the 1000px panel');
  // Until a width is chosen, the stylesheet's width is where a drag starts.
  get('inspector').hidden = false;
  get('inspector').width = 532;
  handle.listeners.get('focus')!();
  assert.equal(handle.attributes['aria-valuenow'], '532');
  handle.listeners.get('pointerdown')!({ clientX: 600, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 592 });
  assert.equal(dom.body.style['--inspector-width'], '540px', 'dragging left widens it from its drawn width');
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, 540);
  assert.equal(savedStates.at(-1)?.railWidth, undefined, 'the rails keep their own width');
  // Never narrower than 280, nor wider than the panel less 320.
  handle.listeners.get('pointerdown')!({ clientX: 500, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: 5000 });
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, 280);
  handle.listeners.get('pointerdown')!({ clientX: 500, button: 0 });
  dom.listeners.get('pointermove')!({ clientX: -5000 });
  dom.listeners.get('pointerup')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, 680);
  // ArrowLeft widens, ArrowRight narrows, and Shift takes bigger steps.
  handle.listeners.get('keydown')!({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(savedStates.at(-1)?.inspectorWidth, 664);
  handle.listeners.get('keydown')!({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(savedStates.at(-1)?.inspectorWidth, 680);
  handle.listeners.get('keydown')!({ key: 'ArrowRight', shiftKey: true, preventDefault() {} });
  assert.equal(savedStates.at(-1)?.inspectorWidth, 632);
  handle.listeners.get('dblclick')!();
  assert.equal(savedStates.at(-1)?.inspectorWidth, undefined);
  assert.equal(dom.body.style['--inspector-width'], undefined);

  const restored = viewer({ inspectorWidth: 2000 });
  assert.equal(restored.dom.body.style['--inspector-width'], '680px', 'a saved width is fitted to the panel');
  assert.equal(viewer({ inspectorWidth: 500 }).dom.body.style['--inspector-width'], '500px');

  // Beside an open Sources rail, the list keeps its room in what is left.
  const beside = viewer({ inspectorWidth: 2000 });
  const split = beside.get('contentSplit');
  split.width = 764;
  beside.get('inspector').parent = split;
  beside.get('inspectorResizer').listeners.get('focus')!();
  assert.equal(beside.dom.body.style['--inspector-width'], '444px');
});

test('a narrower panel narrows a chosen width once a frame, however many resize events arrive', () => {
  const { dom, runtime, flushFrames } = viewer({ inspectorWidth: 600, railWidth: 500 });
  flushFrames();
  assert.equal(dom.body.style['--inspector-width'], '600px');
  runtime.window.innerWidth = 700;
  for (let i = 0; i < 5; i++) runtime.window.listeners.get('resize')!();
  assert.equal(dom.body.style['--inspector-width'], '600px', 'nothing is measured until the frame');
  flushFrames();
  assert.equal(dom.body.style['--inspector-width'], '380px', 'the list keeps 320px of the 700px panel');
  assert.equal(dom.body.style['--rail-width'], '460px', 'the table keeps 240px beside the rail');
});
