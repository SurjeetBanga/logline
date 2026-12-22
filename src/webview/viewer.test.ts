import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInContext } from 'node:vm';
import { Element, clickOn, rowButton, loadPanel, viewer } from '../test/webview-harness';

test('More actions supports keyboard navigation and restores focus on dismissal', () => {
  const { get, dom } = viewer();
  get('actionsMenu').hidden = true;
  get('actionsMenu').className = 'actions-menu';
  get('moreActions').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('actionsMenu').hidden, false);
  assert.equal(get('actionsMenu').style.position, 'fixed');
  assert.equal(dom.activeElement, get('copyResults'));
  const key = (value: string) => get('actionsMenu').listeners.get('keydown')!({ key: value, preventDefault() {} });
  key('ArrowUp');
  assert.equal(dom.activeElement, get('about'));
  key('ArrowDown');
  assert.equal(dom.activeElement, get('copyResults'));
  key('End');
  assert.equal(dom.activeElement, get('about'));
  key('Home');
  assert.equal(dom.activeElement, get('copyResults'));
  key('ArrowDown');
  assert.equal(dom.activeElement, get('export'));
  key('Tab');
  assert.equal(get('actionsMenu').hidden, true);
  assert.equal(dom.activeElement, get('moreActions'));
  get('moreActions').listeners.get('keydown')!({ key: 'ArrowUp', preventDefault() {} });
  assert.equal(dom.activeElement, get('about'));
  dom.listeners.get('keydown')!({ key: 'Escape' });
  assert.equal(get('actionsMenu').hidden, true);
  assert.equal(dom.activeElement, get('moreActions'));
});

test('More actions preserves commands and closes after selection or an outside click', () => {
  const { get, dom, messages } = viewer();
  for (const [id, type] of [
    ['export', 'export'],
    ['config', 'config'],
    ['help', 'showGuide'],
    ['suggestFeature', 'suggestFeature'],
    ['about', 'showAbout'],
    ['clear', 'clear'],
  ]) {
    get('actionsMenu').hidden = true;
    const before = messages.length;
    get('moreActions').listeners.get('click')!({ stopPropagation() {} });
    get(id).listeners.get('click')!();
    assert.equal(messages.find((message, index) => index >= before && message.type === type)?.type, type);
    assert.equal(get('actionsMenu').hidden, true);
    assert.equal(get('moreActions').attributes['aria-expanded'], 'false');
    assert.equal(dom.activeElement, get('moreActions'));
  }
  get('moreActions').listeners.get('click')!({ stopPropagation() {} });
  dom.listeners.get('click')!({ target: get('search') });
  assert.equal(get('actionsMenu').hidden, true);
});

test('Copy filtered results is offered for an active filter and requests the filtered rows', () => {
  const { get, messages } = viewer();
  assert.equal(get('copyResults').hidden, false);
  get('copyResults').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'copyFiltered',
    query: 'timeout',
    levels: ['error'],
    serverId: 'api',
  });
});

test('snapshot errors release the bridge and keep the next refresh possible', () => {
  const { app, receive, messages, get } = viewer();
  app.bridge.request();
  const requestId = messages.at(-1)?.requestId;
  assert.equal(app.bridge.pending, true);
  receive({ type: 'snapshotError', requestId, message: 'temporary host failure' });
  assert.equal(app.bridge.pending, false);
  assert.equal(get('status').textContent, 'Snapshot failed: temporary host failure');
  app.bridge.request();
  assert.equal(messages.at(-1)?.type, 'snapshot');
});

test('the Live button is only Live or Browse, and selecting an event never says paused', () => {
  const { get, app } = viewer();
  assert.equal(get('follow').dataset.mode, 'live');
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(get('follow').dataset.mode, 'live', 'an open event does not stop Live');
  assert.doesNotMatch(get('mode').textContent, /Paused/);
  get('older').listeners.get('click')!();
  assert.equal(get('follow').dataset.mode, 'browse');
  assert.doesNotMatch(get('mode').textContent, /Paused/);
  assert.equal(app.state.selected, 42);
  get('follow').listeners.get('click')!();
  assert.equal(get('follow').dataset.mode, 'live');
  assert.equal(app.state.selected, 42, 'returning to Live keeps the open event');
});

test('the terminal capture toggle exposes explicit state labels', () => {
  const { get, receive } = viewer();
  const snapshot = (captureTerminals: boolean, captureStatus: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      total: 100,
      retained: 100,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      captureTerminals,
      captureStatus,
    });
  assert.equal(get('captureToggle').textContent, 'Capture off');

  snapshot(false, { state: 'off', detail: 'Terminal capture is off', active: 0, failed: 0 });
  assert.equal(get('captureToggle').attributes['aria-pressed'], 'false');

  snapshot(true, { state: 'waiting', detail: 'Ready for the next supported terminal command', active: 0, failed: 0 });
  assert.equal(get('captureToggle').textContent, 'Capture on');
  assert.equal(get('captureToggle').attributes['aria-pressed'], 'true');

  snapshot(true, { state: 'capturing', detail: 'Capturing terminal command', active: 1, failed: 0 });
  assert.equal(get('captureToggle').textContent, 'Capturing…');

  snapshot(true, { state: 'attention', detail: '1 terminal capture failed', active: 0, failed: 1 });
  assert.equal(get('captureToggle').textContent, 'Capture needs attention');
});

test('an update received during a snapshot queues another request without hiding the current rows', () => {
  const { receive, messages, app } = viewer();
  app.bridge.request();
  const count = messages.length;
  receive({ type: 'update' });
  assert.equal(messages.length, count, 'only one snapshot is in flight');
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    columns: [],
    events: [{ id: 101, level: 'error', message: 'latest' }],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.equal(app.table.events[0].id, 101);
  assert.equal(messages.length, count + 1);
  assert.equal(messages.at(-1)?.type, 'snapshot');
});

test('unchanged snapshot controls preserve their DOM and update when metadata changes', () => {
  const { get, app } = viewer();
  const render = () =>
    (() => {
      app.search.renderSearchState({
        saved: [{ id: 'saved', name: 'Errors', query: 'error', createdAt: 0, lastUsedAt: 0 }],
      });
      app.state.columnFields = ['custom'];
      app.table.renderFieldList();
    })();
  render();
  const search = get('savedSearchList').firstChild;
  const field = get('fieldList').firstChild;
  render();
  assert.equal(get('savedSearchList').firstChild, search);
  assert.equal(get('fieldList').firstChild, field);
  (() => {
    app.search.renderSearchState({ saved: [] });
    app.state.columnFields = ['next'];
    app.table.renderFieldList();
  })();
  assert.notEqual(get('savedSearchList').firstChild, search);
  assert.notEqual(get('fieldList').firstChild, field);
  const unchecked = get('fieldList').firstChild;
  app.table.resetAutomaticColumns();
  app.table.updateColumns(['next'], true);
  assert.notEqual(get('fieldList').firstChild, unchecked);
  assert.equal((get('fieldList').firstChild.firstChild as Element & { checked: boolean }).checked, true);
});

test('disposing a viewer removes host listeners and cancels queued rendering', () => {
  const { app, get, receive, flushFrames } = viewer();
  app.table.scheduleRenderWindow(true);
  const scroll = get('viewport').scrollTop;
  app.dispose();
  flushFrames();
  assert.equal(get('viewport').scrollTop, scroll);
  assert.throws(() => receive({ type: 'update' }), /is not a function/);
});

test('the packaged browser entry starts and renders without a module loader', () => {
  const { app, runtime, get, messages, receive } = viewer();
  app.dispose();
  messages.length = 0;
  runInContext(readFileSync(path.join(__dirname, '../../media/viewer.js'), 'utf8'), runtime);
  assert.equal(messages[0]?.type, 'snapshot');
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 7,
    status: 'Running',
    command: 'smoke',
    running: true,
    total: 1,
    retained: 1,
    discarded: 0,
    bytes: 100,
    maxBytes: 1000,
    truncated: 0,
    columns: [],
    events: [{ id: 7, level: 'info', message: 'Packaged viewer ready' }],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.equal(get('status').textContent, 'Running');
  assert.equal(get('logs').querySelector('.message-button')?.textContent, 'Packaged viewer ready');
});

test('the panel entry starts the viewer and reports the first failure of its own script, by its type only', () => {
  const { app, runtime, messages } = viewer();
  app.dispose();
  messages.length = 0;
  loadPanel();
  require('./main');
  assert.equal(messages[0]?.type, 'snapshot');
  const { window } = runtime as { window: Element };
  // A ResizeObserver loop notice is not a failure, and leaves the report for the first real one.
  window.listeners.get('error')!({ type: 'error', message: 'ResizeObserver loop limit exceeded', error: null });
  window.listeners.get('error')!({ type: 'error', message: 'boom at token=abc', error: new TypeError('boom') });
  window.listeners.get('unhandledrejection')!({ type: 'unhandledrejection', reason: new Error('later') });
  const reports = messages.filter((message) => message.type === 'panelError');
  // With the tab shown then, so it says where in the panel the failure was.
  assert.deepEqual(JSON.parse(JSON.stringify(reports)), [
    { type: 'panelError', kind: 'TypeError', rejected: false, view: 'logs' },
  ]);
});

test('Help opens What’s new for unread highlights and the guide after acknowledgement', () => {
  const { get, receive, messages } = viewer();
  receive({ type: 'guideStatus', version: '1.7.0', unread: true });
  get('help').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'showGuide');
  assert.equal(messages.at(-1)?.section, 'whatsNew');
  receive({ type: 'guideStatus', version: '1.7.0', unread: false });
  get('help').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'showGuide');
  assert.equal(messages.at(-1)?.section, 'guide');
});

test('the status bar counts matches, pages compactly, and shows memory with its details', () => {
  const { get, messages, receive } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 100,
    status: 'Imported 19 events',
    total: 2214,
    retained: 2214,
    discarded: 0,
    bytes: 18 * 1048576,
    maxBytes: 100 * 1048576,
    truncated: 3,
    events: [{ id: 1, message: 'one', level: 'info', timestamp: '12:00' }],
    columns: [],
    page: 1,
    pages: 4,
    matched: 1204,
  });
  assert.equal(get('page').textContent, '1,204 matches');
  assert.equal(get('pageNumber').textContent, '2 / 4');
  assert.equal(get('status').hidden, false, 'news is shown');
  assert.equal(get('status').textContent, 'Imported 19 events');
  assert.equal(get('memoryText').textContent, '18 / 100 MiB');
  assert.equal(get('memoryFill').style.width, '18%');
  const details = get('memoryDetails').children.map((child) => child.textContent);
  assert.deepEqual(details.slice(0, 4), ['Received', '2,214', 'Kept', '2,214']);
  assert.ok(details.includes('Lines cut short') && details.includes('3'));
  get('memorySettings').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'config', setting: 'logline.maxMemoryMb' });
  assert.equal(get('counts').hidden, true, 'memory stays out of the status bar below 80% of the limit');
  get('statusPanel').hidden = true;
  get('statusIcon').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('statusPanel').hidden, false, 'the status icon opens the status panel');
  get('statusTroubleshoot').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'showStatus');
  assert.equal(get('mode').hidden, true, 'plain Live is what the Live button says');
});

test('More actions holds the data actions, and its keys skip Copy filtered results without a filter', () => {
  const { get, messages, app } = viewer({
    query: '',
    server: '',
    levels: ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unclassified'],
  });
  get('clear').listeners.get('click')!();
  assert.equal(messages.at(-2)?.type, 'clear', 'Clear logs is a menu item');
  assert.equal(get('copyResults').hidden, true, 'nothing to copy beyond the export without a filter');
  get('actionsMenu').hidden = true;
  get('moreActions').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  get('actionsMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  get('actionsMenu').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(app.search.query(), '');
  assert.notEqual(get('copyResults').focusCalls.length, 1, 'the hidden item is never focused');
  assert.equal(get('export').focusCalls.length, 1, 'Export is the first item shown without a filter');
});

test('Got it hides the first-run tip for good', () => {
  const { get, receive, savedStates } = viewer();
  assert.equal(get('rowHint').hidden, false);
  get('rowHintDismiss').listeners.get('click')!();
  assert.equal(get('rowHint').hidden, true);
  assert.equal(savedStates.at(-1)!.rowHintDismissed, true);
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [{ id: 44, message: 'later', level: 'info', timestamp: '12:02', stream: 'stdout' }],
    columns: [],
    page: 0,
    pages: 1,
    matched: 1,
  });
  assert.equal(get('rowHint').hidden, true, 'later snapshots keep it hidden');
});

test('live rows hold while the pointer is over them and catch up when it leaves', () => {
  const { get, receive } = viewer();
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  assert.deepEqual(ids(), [42]);
  get('viewport').listeners.get('pointerenter')!();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [
      { id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' },
      { id: 43, message: 'next', level: 'info', timestamp: '12:01', stream: 'stdout' },
    ],
    columns: [],
    page: 0,
    pages: 2,
    matched: 101,
  });
  assert.deepEqual(ids(), [42], 'rows do not move under the pointer');
  assert.match(get('mode').textContent, /held while you point at the table/);
  get('viewport').listeners.get('pointerleave')!();
  assert.deepEqual(ids(), [43, 42], 'the newest row is on top');
  assert.equal(get('mode').textContent, 'Live · newest 1,000');
});

test('a changed filter shows its results at once while the pointer is over the rows', () => {
  const { get, receive } = viewer();
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const snapshot = (events: number[]) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 101,
      status: 'Running',
      command: 'node server',
      running: true,
      total: 101,
      retained: 101,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: events.map((id) => ({ id, message: `tool ${id}`, level: 'info', timestamp: '12:01', stream: 'stdout' })),
      columns: [],
      page: 0,
      pages: 1,
      matched: events.length,
    });
  get('viewport').listeners.get('pointermove')!();
  get('search').value = 'action:tool';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  snapshot([40, 41]);
  assert.deepEqual(ids(), [41, 40], 'the filter answers without waiting for the pointer to rest');
  get('viewport').listeners.get('pointermove')!();
  snapshot([40, 41, 43]);
  assert.deepEqual(ids(), [41, 40], 'new rows of the same filter still hold under the pointer');
});

test('a pointer resting on the table stops holding live rows after two seconds', () => {
  const { get, receive, runtime, timers } = viewer();
  let now = 1_000_000;
  runInContext('Date.now = () => globalThis.fakeNow()', runtime);
  (runtime as Record<string, unknown>).fakeNow = () => now;
  const ids = () =>
    get('logs')
      .querySelectorAll('.event-row')
      .map((row) => Number(row.dataset.id));
  const snapshot = (extra: number[]) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 101,
      status: 'Running',
      command: 'node server',
      running: true,
      total: 101,
      retained: 101,
      discarded: 0,
      bytes: 1000,
      maxBytes: 10000,
      truncated: 0,
      events: [
        { id: 42, message: 'timeout', level: 'error', timestamp: '12:00', stream: 'stderr' },
        ...extra.map((id) => ({ id, message: `next ${id}`, level: 'info', timestamp: '12:01', stream: 'stdout' })),
      ],
      columns: [],
      page: 0,
      pages: 2,
      matched: 101,
    });
  const runTimers = () => {
    // Copy: timers are deleted while running.
    for (const [id, callback] of Array.from(timers)) {
      timers.delete(id);
      callback();
    }
  };
  get('viewport').listeners.get('pointermove')!();
  snapshot([43]);
  assert.deepEqual(ids(), [42], 'held while the pointer moves');
  now += 1500;
  get('viewport').listeners.get('pointermove')!();
  now += 1500;
  runTimers();
  assert.deepEqual(ids(), [42], 'still held: the pointer moved 1.5 seconds ago');
  now += 600;
  runTimers();
  assert.deepEqual(ids(), [43, 42], 'released after two seconds without movement');
  snapshot([43, 44]);
  assert.deepEqual(ids(), [44, 43, 42], 'a resting pointer no longer holds new rows');
});

test('snapshots apply editor requests once and reflect the OpenTelemetry receiver', () => {
  const { get, app, receive, messages } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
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
      ...extra,
    });
  snapshot({
    applyQuery: 'message:/user.*logged\\s+in/',
    otlp: { running: true, endpoint: 'http://127.0.0.1:4318' },
    traceCount: 12,
    status: 'OpenTelemetry receiver on http://127.0.0.1:4318',
  });
  assert.equal(app.search.query(), 'message:/user.*logged\\s+in/');
  assert.equal(get('otlpStatus').hidden, false, 'the chip shows while the receiver runs');
  assert.equal(get('otlpStatus').textContent, 'OpenTelemetry 127.0.0.1:4318');
  assert.equal(get('otlpStatus').attributes['aria-pressed'], 'true');
  assert.equal(get('status').textContent, 'Ready', 'the chip replaces the receiver status text');
  assert.equal(get('status').hidden, true, 'a steady state is not news');
  assert.match(get('traces').title, /12 traces/);
  get('otlpStatus').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: false });
  snapshot({ openTrace: 'abc123', otlp: { running: false } });
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('inspectorTitle').textContent, 'Trace abc123');
  assert.equal(get('inspector').hidden, false);
  assert.equal(get('otlpStatus').textContent, 'OpenTelemetry off');
  assert.equal(get('otlpStatus').attributes['aria-pressed'], 'false');
  assert.equal(get('otlpStatus').hidden, true, 'the chip hides once the receiver stops without an error');
  get('otlpStatus').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: true });
});

test('the Update button shows only while there is an update, and follows it to Reload', () => {
  const { get, messages, receive } = viewer({}, { hidden: ['updateButton'] });
  const button = get('updateButton');
  assert.equal(button.hidden, true);
  receive({ type: 'snapshot', update: { version: '1.20.0', state: 'available' } });
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Update');
  assert.match(button.title, /Update Logline to 1\.20\.0/);
  button.listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'installUpdate');
  receive({ type: 'snapshot', update: { version: '1.20.0', state: 'installing' } });
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, 'Updating…');
  receive({ type: 'snapshot', update: { version: '1.20.0', state: 'ready' } });
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Reload');
  receive({ type: 'snapshot' });
  assert.equal(button.hidden, true);
});

test('an empty panel offers the ways to get logs in, until something is captured', () => {
  const { get, receive, messages } = viewer();
  const snapshot = (total: number, captureTerminals: boolean) =>
    receive({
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
      captureTerminals,
      captureStatus: { state: captureTerminals ? 'waiting' : 'off', detail: '', active: 0, failed: 0 },
    });
  snapshot(0, false);
  assert.equal(get('emptyActions').hidden, false);
  assert.equal(get('emptyCapture').hidden, false);
  assert.match(get('empty').textContent, /Nothing captured yet/);
  assert.equal(get('emptyRunCommand').hidden, false, 'running a command captures it whatever the setting');
  assert.equal(get('emptyShellDocs').hidden, true);
  assert.equal(get('emptyWelcome').hidden, true, 'only a first run is welcomed');
  for (const [button, action] of [
    ['emptyRunCommand', 'runCommand'],
    ['emptyCapture', 'capture'],
    ['emptyOpenFile', 'openFile'],
    ['emptyConnection', 'connection'],
    ['emptyAgent', 'agent'],
  ]) {
    get(button).listeners.get('click')!();
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'emptyAction', action });
  }
  // More actions opens a browser, with or without logs.
  get('openBrowser').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'openBrowser' });
  // With capture on, that button has nothing left to do.
  snapshot(0, true);
  assert.equal(get('emptyCapture').hidden, true);
  assert.match(get('empty').textContent, /Capture is on/);
  assert.equal(get('emptyUnreadable').hidden, true, 'every terminal can be read');
  // A search that finds nothing among captured logs is not an empty panel.
  snapshot(100, true);
  assert.equal(get('emptyActions').hidden, true);
  assert.equal(get('empty').textContent, 'No matching events in retained history.');
});

test('an empty panel says when capture is on but a terminal cannot be read, and what to do', () => {
  const { get, receive, messages } = viewer();
  const snapshot = (total: number, captureStatus: Record<string, unknown>) =>
    receive({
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
      captureStatus: { state: 'attention', detail: '', active: 0, failed: 0, ...captureStatus },
    });
  snapshot(0, { unreadable: 1, shell: 'powershell' });
  assert.equal(get('emptyUnreadable').hidden, false);
  assert.equal(get('empty').hidden, true, 'not the sentence that says to run the app in a terminal');
  assert.equal(
    get('emptyUnreadableTitle').textContent,
    "Capture is on, but Logline can't read your PowerShell terminal.",
  );
  assert.match(get('emptyUnreadableDetail').textContent, /execution policy.*Run Command/);
  for (const [button, action] of [
    ['emptyRunCommand', 'runCommand'],
    ['emptyShellDocs', 'shellDocs'],
  ]) {
    assert.equal(get(button).hidden, false);
    get(button).listeners.get('click')!();
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'emptyAction', action });
  }
  assert.equal(get('emptyPowershell').hidden, true, 'nothing to open in its place unless the editor can');
  // Where a PowerShell Logline can read can be opened, it leads.
  snapshot(0, { unreadable: 1, shell: 'powershell', fixable: true });
  assert.equal(get('emptyPowershell').hidden, false);
  assert.match(get('emptyUnreadableDetail').textContent, /Open PowerShell \(Logline\).*changes no setting/);
  assert.equal(get('emptyRunCommand').classList.contains('empty-primary'), false);
  get('emptyPowershell').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'emptyAction', action: 'powershell' });
  snapshot(0, { unreadable: 2, shell: 'cmd', fixable: true });
  assert.equal(get('emptyPowershell').hidden, true, 'only for PowerShell');
  assert.equal(get('emptyRunCommand').classList.contains('empty-primary'), true);
  assert.equal(get('emptyUnreadableTitle').textContent, "Capture is on, but Logline can't read 2 of your terminals.");
  // The cause found leads with its own fix.
  snapshot(0, { unreadable: 1, shell: 'powershell', fixable: true, cause: 'setting_off' });
  assert.equal(get('emptyShellFix').hidden, false);
  assert.equal(get('emptyShellFix').textContent, 'Turn On Shell Integration');
  assert.equal(get('emptyShellFix').classList.contains('empty-primary'), true);
  assert.equal(get('emptyPowershell').hidden, true, 'the setting is the fix, in any terminal');
  assert.equal(get('emptyRunCommand').classList.contains('empty-primary'), false);
  assert.match(get('emptyUnreadableDetail').textContent, /turned off in your settings/);
  get('emptyShellFix').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'emptyAction', action: 'shellFix' });
  snapshot(0, { unreadable: 1, shell: 'powershell', fixable: true, cause: 'custom_args' });
  assert.equal(get('emptyPowershell').hidden, false, 'PowerShell (Logline) needs no change, so it leads');
  assert.equal(get('emptyShellFix').textContent, 'Add to PowerShell Profile…');
  assert.equal(get('emptyShellFix').classList.contains('empty-primary'), false);
  snapshot(0, { unreadable: 1, shell: 'powershell', fixable: true, cause: 'group_policy' });
  assert.equal(get('emptyPowershell').hidden, true, 'Group Policy wins over its policy too');
  assert.equal(get('emptyShellFix').hidden, true);
  assert.equal(get('emptyRunCommand').classList.contains('empty-primary'), true);
  assert.match(get('emptyUnreadableDetail').textContent, /Group Policy/);
  // Once something is captured, the panel is no longer empty, whatever the terminals.
  snapshot(5, { unreadable: 1, shell: 'powershell' });
  assert.equal(get('emptyUnreadable').hidden, true);
  assert.equal(get('emptyActions').hidden, true);
});

const quietSnapshot = {
  type: 'snapshot',
  generation: 1,
  newest: 100,
  status: 'Ready',
  command: '',
  running: false,
  total: 0,
  retained: 0,
  discarded: 0,
  bytes: 0,
  maxBytes: 10000,
  truncated: 0,
  events: [],
  columns: [],
  page: 0,
  pages: 1,
  matched: 0,
};

test('the status icon opens a status panel showing capture, receiver and agents, with a switch for each', () => {
  const { get, receive, messages } = viewer();
  receive({
    ...quietSnapshot,
    captureTerminals: true,
    otlp: { running: true, endpoint: 'http://127.0.0.1:4318' },
    agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
  });
  get('statusPanel').hidden = true;
  get('statusIcon').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('statusPanel').hidden, false);
  assert.equal(get('statusIcon').attributes['aria-expanded'], 'true');
  assert.equal(get('statusCaptureText').textContent, 'On');
  assert.equal(get('statusCapture').textContent, 'Turn off');
  assert.equal(get('statusOtlpText').textContent, 'On · 127.0.0.1:4318');
  assert.equal(get('statusOtlp').textContent, 'Stop');
  assert.equal(get('statusAgentsText').textContent, get('shareScope').textContent);
  assert.notEqual(get('statusAgentsText').textContent, 'Not sharing');
  get('statusCapture').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleTerminalCapture', enabled: false });
  get('statusOtlp').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: false });

  receive({ ...quietSnapshot, captureTerminals: false, otlp: { running: false } });
  assert.equal(get('statusCaptureText').textContent, 'Off');
  assert.equal(get('statusCapture').textContent, 'Turn on');
  assert.equal(get('statusOtlpText').textContent, 'Off');
  assert.equal(get('statusOtlp').textContent, 'Start');
  assert.equal(get('statusAgentsText').textContent, 'Not sharing');
  get('statusCapture').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleTerminalCapture', enabled: true });
  get('statusOtlp').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'toggleOtlp', enabled: true });

  get('statusTroubleshoot').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'showStatus' });
  assert.equal(get('statusPanel').hidden, true, 'troubleshooting closes the panel');
});

test('the Issues chip shows a count, opens the Issues view with its tab, and the tab goes when the view is left', () => {
  const { get, receive, app } = viewer();
  const finding = { siteId: 'a\u00001', code: 'secret', severity: 'warning', message: 'm', file: 'a.ts', line: 1 };
  assert.equal(get('issuesChip').hidden, true, 'hidden while log doctor is off');
  receive({ ...quietSnapshot, doctor: { revision: 1, total: 0, findings: [] } });
  assert.equal(get('issuesChip').hidden, true, 'hidden with nothing found');
  assert.equal(get('statusIssuesRow').hidden, false);
  assert.equal(get('statusIssuesText').textContent, 'No problems found so far');
  receive({ ...quietSnapshot, doctor: { revision: 2, total: 4, findings: [finding] } });
  assert.equal(get('issuesChip').hidden, false);
  assert.equal(get('doctorCount').textContent, '4 issues');
  assert.equal(get('statusIssuesText').textContent, '4 problems with log statements');
  assert.equal(get('doctor').hidden, true);
  get('issuesChip').listeners.get('click')!();
  assert.equal(app.views.active(), 'doctor');
  assert.equal(get('doctor').hidden, false);
  assert.equal(get('doctorView').hidden, false);
  get('logsTab').listeners.get('click')!();
  assert.equal(app.views.active(), 'logs');
  assert.equal(get('doctor').hidden, true);
  get('statusIssues').listeners.get('click')!();
  assert.equal(app.views.active(), 'doctor', 'the status panel opens the view too');
  receive({ ...quietSnapshot, doctor: { revision: 3, total: 1, findings: [finding] } });
  assert.equal(get('doctorCount').textContent, '1 issue');
  receive(quietSnapshot);
  assert.equal(get('issuesChip').hidden, true);
  assert.equal(get('statusIssuesRow').hidden, true, 'no row when log doctor is off');
  assert.equal(app.views.active(), 'doctor', 'the open view stays, and says log doctor is off');
  assert.equal(get('doctorList').children[0].children[0].children[0].textContent, 'Log doctor is off');
  get('logsTab').listeners.get('click')!();
  assert.equal(get('doctor').hidden, true);
});

test('More actions › Show opens Metrics, Issues, and Compare before they have data, each with its empty state', () => {
  const { get, receive, app, messages } = viewer({}, { hidden: ['metrics', 'compare'] });
  receive(quietSnapshot);
  for (const [item, tab] of [
    ['showMetrics', 'metrics'],
    ['showIssues', 'doctor'],
    ['showCompare', 'compare'],
  ] as const) {
    get(item).listeners.get('click')!();
    assert.equal(app.views.active(), tab, item);
    assert.equal(get(tab).hidden, false, `${tab} shows its tab while it is open`);
    receive(quietSnapshot);
    assert.equal(app.views.active(), tab, `${tab} stays open without data`);
    assert.equal(get(tab).hidden, false);
  }
  assert.ok(
    messages.some((message) => message.type === 'metrics'),
    'Metrics loads its list',
  );
  // Each says so in a card, which starts what it needs.
  const heading = (card: { children: { children: { textContent: string }[] }[] }) =>
    card.children[0].children[0].textContent;
  assert.equal(heading(get('doctorList').children[0]), 'Log doctor is off');
  const openSetting = get('doctorList').children[0].children[1].children[0];
  openSetting.listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'config', setting: 'logline.logDoctor' });
  assert.equal(heading(get('compareEmpty').children[0]), 'Nothing to compare with yet');
  assert.equal(get('compareStatus').textContent, 'Nothing to compare with yet');
  get('compareEmpty').children[0].children[1].children[0].listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'import' });
  get('logsTab').listeners.get('click')!();
  receive(quietSnapshot);
  assert.deepEqual(
    ['metrics', 'doctor', 'compare'].map((tab) => get(tab).hidden),
    [true, true, true],
    'each goes again once left without data',
  );
});

test('the Add logs menu offers each way to bring logs in, and hides the receiver item while it runs', () => {
  const { get, receive, messages } = viewer();
  get('railAddMenu').hidden = true;
  const expected: [string, Record<string, unknown>][] = [
    ['railAddRun', { type: 'run' }],
    ['manage', { type: 'manageServers' }],
    ['railAddFile', { type: 'followFile' }],
    ['railAddSystem', { type: 'followSystemLog' }],
    ['railAddDocker', { type: 'followDocker' }],
    ['railAddKubernetes', { type: 'followKubernetes' }],
    ['openBrowser', { type: 'openBrowser' }],
    ['railAddOtlp', { type: 'toggleOtlp', enabled: true }],
    ['import', { type: 'import' }],
    ['railAddService', { type: 'addConnection', category: 'logs' }],
    ['railAddCi', { type: 'addConnection', category: 'ci' }],
    ['railAddDatabase', { type: 'addConnection', category: 'database' }],
  ];
  for (const [id, message] of expected) {
    get('railAdd').listeners.get('click')!({ stopPropagation() {} });
    assert.equal(get('railAddMenu').hidden, false);
    get(id).listeners.get('click')!();
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), message, id);
    assert.equal(get('railAddMenu').hidden, true, `${id} closes the menu`);
  }
  assert.equal(get('railAddOtlp').hidden, false);
  receive({ ...quietSnapshot, otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  assert.equal(get('railAddOtlp').hidden, true);
  receive({ ...quietSnapshot, otlp: { running: false } });
  assert.equal(get('railAddOtlp').hidden, false);
});

test('the Add logs menu offers agent sessions while they are off or an agent was removed', () => {
  const { get, receive, messages } = viewer();
  receive({ ...quietSnapshot });
  assert.equal(get('railAddAgents').hidden, true);
  receive({ ...quietSnapshot, agentSessionsOffer: true });
  assert.equal(get('railAddAgents').hidden, false);
  get('railAddAgents').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'showAgentSessions' });
});

test('the Add logs menu moves between its shown items with the arrow, Home, and End keys', () => {
  const { get, dom, receive } = viewer();
  receive({ ...quietSnapshot, otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  get('railAddMenu').hidden = true;
  get('railAdd').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(dom.activeElement, get('railAddRun'));
  const key = (value: string) => get('railAddMenu').listeners.get('keydown')!({ key: value, preventDefault() {} });
  key('End');
  assert.equal(dom.activeElement, get('railAddDatabase'), 'the hidden receiver item is skipped');
  key('ArrowDown');
  assert.equal(dom.activeElement, get('railAddRun'));
  key('ArrowUp');
  assert.equal(dom.activeElement, get('railAddDatabase'));
  key('Home');
  assert.equal(dom.activeElement, get('railAddRun'));
  key('Tab');
  assert.equal(get('railAddMenu').hidden, true);
});

test('the receiver chip shows only while it runs or has failed, and the memory chip only near the limit', () => {
  const { get, receive } = viewer();
  receive({ ...quietSnapshot, otlp: { running: false } });
  assert.equal(get('otlpStatus').hidden, true);
  receive({ ...quietSnapshot, otlp: { running: false, error: 'port in use' } });
  assert.equal(get('otlpStatus').hidden, false);
  receive({ ...quietSnapshot, otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  assert.equal(get('otlpStatus').hidden, false);

  receive({ ...quietSnapshot, total: 5, retained: 5, bytes: 79, maxBytes: 100 * 1048576 });
  assert.equal(get('counts').hidden, true);
  receive({ ...quietSnapshot, total: 5, retained: 5, bytes: 85 * 1048576, maxBytes: 100 * 1048576 });
  assert.equal(get('counts').hidden, false);
  assert.equal(get('memoryText').textContent, '85 / 100 MiB');
  get('statusPanel').hidden = true;
  get('counts').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('statusPanel').hidden, false, 'the memory chip opens the status panel');
});

test('the pager hides with one page, and an empty panel says there are no logs yet', () => {
  const { get, receive } = viewer();
  const pager = new Element();
  get('pageNumber').parent = pager;
  receive({ ...quietSnapshot, total: 10, retained: 10, matched: 10, pages: 3 });
  assert.equal(pager.hidden, false);
  assert.equal(get('page').textContent, '10 matches');
  receive({ ...quietSnapshot, total: 10, retained: 10, matched: 10, pages: 1 });
  assert.equal(pager.hidden, true);
  receive({ ...quietSnapshot, total: 10, retained: 10, matched: 0 });
  assert.equal(get('page').textContent, 'No matches');
  assert.equal(get('page').textContent === 'No logs yet', false);
  receive(quietSnapshot);
  assert.equal(get('page').textContent, 'No logs yet');
});

test('choosing a saved search restores its query, source, and levels', () => {
  const { get, app, receive } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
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
      ...extra,
    });
  const saved = [{ id: 's1', name: 'Slow', query: 'slow', levels: ['warn'], serverId: 'worker' }];
  snapshot({ searches: { saved } });
  assert.notEqual(app.search.query(), 'slow', 'listing it changes nothing');
  const button = get('savedSearchList').firstChild.firstChild as Element & { listeners: Map<string, Function> };
  button.listeners.get('click')!({ stopPropagation() {}, preventDefault() {} });
  assert.equal(get('search').value, 'slow');
  assert.equal(app.state.selectedServer, 'worker');
  assert.deepEqual([...app.state.checkedLevels], ['warn']);
});
