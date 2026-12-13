import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer, railSnapshot } from '../test/webview-harness';

test('the Connection form opens as a tab of the panel, and closes back to the tab it came from', () => {
  const { get, messages, receive } = viewer();
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  // A view starting up asks for a form left open in an earlier one.
  assert.ok(messages.some((message) => message.type === 'connectionForm' && message.request.type === 'resume'));
  // Opened even by a snapshot whose rest is skipped, as one that selects another source is.
  receive({ ...railSnapshot, applySource: 'worker', openConnectionForm: { session: 3, title: 'Edit App DB' } });
  assert.equal(get('connectionTab').hidden, false);
  assert.equal(get('connectionTabLabel').textContent, 'Edit App DB');
  assert.equal(get('connectionView').hidden, false);
  assert.equal(get('logsView').hidden, true);
  assert.deepEqual(plain(messages.at(-2)), { type: 'connectionForm', session: 3, request: { type: 'ready' } });
  // Usage counts hear which tab opened, and that nothing the panel knows of opened it.
  assert.deepEqual(plain(messages.at(-1)), { type: 'viewOpened', view: 'connection', from: 'other' });
  // Its rail lists every connection, the one being edited marked, each to edit or remove.
  const saved = (id: string, label: string, type: string) => ({
    id,
    sourceId: `conn:${id}`,
    label,
    type,
    mapped: type === 'datadog',
    sql: type !== 'datadog',
    watching: [],
    agents: false,
    tailing: false,
  });
  receive({
    ...railSnapshot,
    connections: [saved('app', 'App DB', 'postgres'), saved('dd', 'Datadog · prod', 'datadog')],
    openConnectionForm: { session: 3, title: 'Edit App DB', connectionId: 'app' },
  });
  assert.equal(get('tabRail').hidden, false);
  assert.equal(get('tabRailTitle').textContent, 'Connections');
  const rows = get('tabRailList').querySelectorAll('.rail-row');
  assert.deepEqual(
    rows.map((row) => row.querySelector('.rail-name')!.textContent),
    ['App DB', 'Datadog · prod'],
  );
  assert.ok(rows[0].classList.contains('selected'));
  assert.equal(rows[0].querySelector('.rail-status')!.textContent, 'No log table · SQL only');
  rows[1].querySelectorAll('.rail-select')[0].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'editConnection', connectionId: 'dd' });
  rows[1].querySelectorAll('.rail-remove')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'removeConnection', connectionId: 'dd' });
  get('tabRailList').querySelectorAll('.rail-add')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'addConnection' });
  // Another tab can be visited meanwhile; the form stays in its tab.
  get('logsTab').listeners.get('click')!();
  assert.equal(get('connectionView').hidden, true);
  assert.equal(get('connectionTab').hidden, false);
  get('connectionTab').listeners.get('click')!();
  assert.equal(get('connectionView').hidden, false);
  // The tab's x cancels the form, as Cancel does.
  assert.equal(get('connectionTabClose').hidden, false);
  get('connectionTabClose').listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionForm', session: 3, request: { type: 'cancel' } });
  // An answer meant for an earlier form is dropped; closing this one hides its tab.
  receive({ type: 'connectionForm', session: 2, update: { type: 'close' } });
  assert.equal(get('connectionTab').hidden, false);
  receive({ type: 'connectionForm', session: 3, update: { type: 'close' } });
  assert.equal(get('connectionTab').hidden, true);
  assert.equal(get('connectionTabClose').hidden, true);
  assert.equal(get('connectionView').hidden, true);
  assert.equal(get('logsView').hidden, false);
  // Going back to Analyze loads it again, as choosing its tab does.
  get('analyze').listeners.get('click')!();
  receive({ ...railSnapshot, openConnectionForm: { session: 4, title: 'New connection' } });
  receive({ type: 'connectionForm', session: 4, update: { type: 'close' } });
  assert.equal(get('analysisView').hidden, false);
  assert.equal(messages.at(-1)?.type, 'analysis');
});
