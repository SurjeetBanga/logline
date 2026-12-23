import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Minute } from '../../core/connections/connection-activity';
import type { ConnectionActivityView } from '../../protocol/connection-messages';
import { railSnapshot, viewer, type Element } from '../../test/webview-harness';

const MINUTE_MS = 60_000;
const NOW = Date.parse('2026-12-22T14:30:30Z');
const FIRST = Date.parse('2026-12-22T13:31:00Z');

const saved = (id: string, label: string, type: string, extra: object = {}) => ({
  id,
  sourceId: `conn:${id}`,
  label,
  type,
  mapped: true,
  sql: false,
  watching: [],
  agents: false,
  tailing: false,
  ...extra,
});
const hour = (read: Record<number, Minute> = {}): Minute[] =>
  Array.from({ length: 60 }, (_, index) => read[index] ?? null);
const activity = (id: string, minutes: Minute[], extra: Partial<ConnectionActivityView> = {}) => ({
  id,
  fromMs: FIRST,
  minutes,
  facts: [['Site', 'datadoghq.com']],
  ...extra,
});

/** The panel on its Connections tab, with what a person would read and press there. */
function connectionsPage(...connections: object[]) {
  const app = viewer();
  const { get, messages, receive, timers } = app;
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const all = (node: Element): Element[] => [node, ...node.children.flatMap(all)];
  const text = (node: Element): string => node.textContent + node.children.map(text).join('');
  const view = get('connectionView');
  /** What shows: nothing hidden, folded away, or behind the opened connection. */
  const visible = (node: Element): Element[] =>
    node.hidden || (node as { inert?: boolean }).inert ? [] : [node, ...node.children.flatMap(visible)];
  const button = (label: string) =>
    visible(view).find((node) => node.listeners.has('click') && !node.disabled && text(node) === label)!;
  const refresh = (...next: object[]) => receive({ ...railSnapshot, timezone: 'UTC', connections: next });
  refresh(...connections);
  get('connectionTab').listeners.get('click')!();
  return {
    ...app,
    refresh,
    plain,
    text,
    button,
    press: (label: string) => button(label).listeners.get('click')!(),
    /** The first shown part with a class. */
    part: (name: string) => visible(view).find((node) => node.classList.contains(name)),
    parts: (name: string) => visible(view).filter((node) => node.classList.contains(name)),
    said: () =>
      visible(view)
        .map((node) => node.textContent)
        .filter(Boolean)
        .join(' | '),
    last: () => plain(messages.at(-1)),
    /** The rows' names and what each says at its end. */
    rows: () =>
      visible(view)
        .filter((node) => node.classList.contains('conn-row'))
        .map((row) => [
          text(all(row).find((node) => node.classList.contains('conn-name'))!.children[0].children[0] ?? row),
          text(all(row).find((node) => node.classList.contains('conn-end') || node.classList.contains('conn-state'))!),
        ]),
    hear: (views: object[], found: object[] = []) =>
      receive({ type: 'connectionActivity', at: NOW, connections: views, found }),
    /** Run the timers waiting now. */
    wait() {
      for (const [id, callback] of Array.from(timers)) {
        timers.delete(id);
        callback();
      }
    },
  };
}

test('with nothing connected, the tab says what it is for and offers what the project uses', () => {
  const page = connectionsPage();
  assert.equal(page.get('connectionView').hidden, false);
  assert.ok(page.messages.some((message) => message.type === 'connectionActivity'));
  assert.equal(page.said(), '', 'nothing is claimed before the extension answers');
  const offer = (where: string) => ({
    id: `file:///${where}`,
    type: 'github-actions',
    file: '.github/workflows',
    where,
  });
  page.hear([], [offer('acme/web'), offer('acme/api')]);
  assert.match(page.said(), /See your other logs here/);
  for (const where of ['acme/web', 'acme/api'])
    assert.ok(page.said().includes(`GitHub Actions | ${where} · found in .github/workflows`), where);
  page.press('Connect');
  assert.deepEqual(page.last(), { type: 'addFoundConnection', id: 'file:///acme/web' });
  page.hear([], [offer('acme/api')]);
  page.press('Connect');
  assert.deepEqual(page.last(), { type: 'addFoundConnection', id: 'file:///acme/api' });
  page.press('Add connection');
  assert.deepEqual(page.last(), { type: 'addConnection' });
});

test('each connection is a row that says how it is, or the one thing to do about it', () => {
  const running = { sessionId: 's', kind: 'fetch', running: true, fetched: 0, kept: 0, local: [], at: 1 };
  const page = connectionsPage(
    saved('dd', 'prod', 'datadog'),
    saved('new', 'staging', 'datadog'),
    saved('aws', 'aws', 'cloudwatch'),
    saved('down', 'down', 'loki'),
    saved('db', 'orders', 'postgres', { mapped: false, sql: true }),
    saved('mongo', 'app', 'mongodb', { mapped: false, sql: true, language: 'mongo' }),
    saved('live', 'live', 'loki', { tailing: true }),
    saved('busy', 'busy', 'loki', { last: running }),
  );
  page.hear([
    activity('dd', hour({ 40: [12, 0], 41: [9, 3] }), { readAt: NOW - 5 * MINUTE_MS }),
    activity('new', hour()),
    activity('aws', hour(), { error: 'The session expired', signIn: true }),
    activity('down', hour(), { error: 'Connection refused' }),
    activity('db', hour()),
    activity('live', hour({ 59: [1, 0] }), { readAt: NOW }),
  ]);
  assert.deepEqual(page.rows(), [
    ['prod', '5 min ago'],
    ['staging', 'Read'],
    ['aws', 'Sign in'],
    ['down', 'Try again'],
    ['orders', 'SQL only'],
    ['app', 'Queries only'],
    ['live', 'Live'],
    ['busy', 'Reading…'],
  ]);
  for (const [label, message] of [
    ['Read', { type: 'connectionRead', connectionId: 'new' }],
    ['Sign in', { type: 'connectionSignIn', connectionId: 'aws' }],
    ['Try again', { type: 'connectionRead', connectionId: 'down' }],
  ] as const) {
    page.press(label);
    assert.deepEqual(page.last(), message);
  }
  // The marker under the pointer says what every line had at that minute.
  const row = page.parts('conn-row')[0];
  row.listeners.get('mousemove')!({ clientX: (140 * 41) / 59 });
  assert.equal(page.rows()[0][1], '9 logs, 3 errors');
  assert.equal(page.rows()[1][1], 'Read', 'a store not read has no count');
  assert.match(page.said(), /14:12/);
  row.listeners.get('mouseleave')!();
  assert.equal(page.rows()[0][1], '5 min ago');
});

test('a connection opens to fill the page at its worst minute, and closes again', () => {
  const page = connectionsPage(saved('dd', 'prod', 'datadog'), saved('loki', 'local', 'loki'));
  const lines = [
    activity('dd', hour({ 40: [12, 0], 41: [1200, 3], 42: [5, 0] }), { readAt: NOW }),
    activity('loki', hour({ 10: [1, 0] }), { readAt: NOW, filter: 'level:info' }),
  ];
  page.hear(lines);
  page.parts('conn-hit')[0].listeners.get('click')!();
  assert.equal(page.parts('conn-row').length, 1, 'the others are folded away');
  assert.match(page.said(), /Datadog, 1,217 logs, 3 errors in the last hour/);
  assert.match(page.said(), /Logs at 14:12/);
  page.wait();
  const fromMs = FIRST + 41 * MINUTE_MS;
  assert.deepEqual(page.last(), { type: 'connectionLogs', connectionId: 'dd', atMs: fromMs });
  page.receive({
    type: 'connectionLogs',
    connectionId: 'dd',
    fromMs,
    sessionId: 'run-1',
    total: 1200,
    logs: [{ level: 'error', message: 'payment timed out', atMs: fromMs + 5000 }],
  });
  assert.match(page.said(), /payment timed out/);
  assert.match(page.said(), /and 1,199 more/);
  // The marker is a slider: it moves to a minute that was read.
  const slider = page.part('conn-slider')!;
  assert.equal(slider.value, '41');
  slider.value = '55';
  slider.listeners.get('input')!();
  assert.match(page.said(), /Logs at 14:13/, 'the nearest minute that was read');
  slider.value = '41';
  slider.listeners.get('input')!();
  // Another connection is one press away, and says when only a search of it was read.
  page.press('local');
  assert.match(page.said(), /Loki, 1 log matching level:info, no errors in the last hour/);
  page.press('Read again');
  assert.deepEqual(page.last(), { type: 'connectionRead', connectionId: 'loki' });
  page.press('Edit');
  assert.deepEqual(page.last(), { type: 'editConnection', connectionId: 'loki' });
  const allow = page.part('conn-switch')!;
  assert.equal(allow.getAttribute('aria-checked'), 'false');
  allow.listeners.get('click')!();
  assert.deepEqual(page.last(), { type: 'connectionAgents', connectionId: 'loki', enabled: true });
  let prevented = 0;
  page.get('connectionView').listeners.get('keydown')!({ key: 'Escape', preventDefault: () => prevented++ });
  assert.equal(prevented, 1);
  assert.equal(page.rows().length, 2);
  page.get('connectionView').listeners.get('keydown')!({ key: 'Escape', preventDefault: () => prevented++ });
  assert.equal(prevented, 1, 'there is nothing left to close');
  // The logs of a minute open in the Logs tab, as the same rows.
  page.parts('conn-hit')[0].listeners.get('click')!();
  page.press('Open in Logs');
  assert.equal(page.get('logsView').hidden, false);
  assert.equal(page.app.search.query(), 'timestamp:[2026-12-22T14:12:00.000Z to 2026-12-22T14:12:59.999Z]');
  assert.equal(page.app.state.selectedServer, 'conn:dd');
  assert.equal(page.app.state.selectedSession, 'run-1');
  assert.equal(page.app.state.currentLevels(), undefined, 'a level filter set earlier does not hide some of them');
});

test('an opened connection with nothing to show says why, and what to do', () => {
  const page = connectionsPage(
    saved('new', 'staging', 'datadog'),
    saved('aws', 'aws', 'cloudwatch'),
    saved('down', 'down', 'loki'),
    saved('db', 'orders', 'postgres', { mapped: false, sql: true }),
    saved('mongo', 'app', 'mongodb', { mapped: false, sql: true, language: 'mongo' }),
    saved('ci', 'shop', 'github-actions'),
    saved('old', 'old', 'github-actions'),
  );
  const job = { atMs: NOW - 5 * 3600_000, name: 'test, run 7', message: '2 tests failed' };
  page.hear([
    activity('new', hour()),
    activity('aws', hour(), { error: 'The session expired', signIn: true }),
    activity('down', hour(), { error: 'Connection refused' }),
    activity('db', hour()),
    activity('mongo', hour()),
    activity('ci', hour({ 5: [3, 1] }), { jobs: [job], readAt: NOW }),
    activity('old', hour(), { jobs: [] }),
  ]);
  const open = (index: number) => {
    if (page.part('conn-back')) page.press('‹ All');
    page.parts('conn-hit')[index].listeners.get('click')!();
    return page.said();
  };
  assert.match(open(0), /Nothing read yet/);
  page.press('Read the last hour');
  assert.deepEqual(page.last(), { type: 'connectionRead', connectionId: 'new' });
  assert.match(open(1), /aws needs you to sign in \| The session expired/);
  page.press('Sign in');
  assert.deepEqual(page.last(), { type: 'connectionSignIn', connectionId: 'aws' });
  assert.match(open(2), /down could not be read \| Connection refused/);
  assert.match(open(3), /This one runs your SQL/);
  page.press('Run SQL…');
  assert.deepEqual(page.last(), { type: 'connectionSql', connectionId: 'db' });
  page.press('Choose a table');
  assert.deepEqual(page.last(), { type: 'editConnection', connectionId: 'db' });
  assert.match(open(4), /This one runs your queries/);
  const ci = open(5);
  assert.match(ci, /GitHub Actions, 1 failed job/);
  assert.match(ci, /09:30 \| test, run 7 \| 2 tests failed/);
  assert.equal(page.part('conn-slider'), undefined, 'jobs are not looked at by the minute');
  assert.match(open(6), /Read the last day/);
});

test('the form opens on the page, connects, and leaves the new connection open while it is read', () => {
  const page = connectionsPage(saved('dd', 'prod', 'datadog'));
  // A view starting up asks for a form left open in an earlier one.
  assert.ok(page.messages.some((message) => message.type === 'connectionForm' && message.request.type === 'resume'));
  page.get('logsTab').listeners.get('click')!();
  // Opened even by a snapshot whose rest is skipped, as one that selects another source is.
  const connections = [saved('dd', 'prod', 'datadog')];
  page.receive({
    ...railSnapshot,
    connections,
    applySource: 'worker',
    openConnectionForm: { session: 3, title: 'New' },
  });
  assert.equal(page.get('connectionView').hidden, false);
  assert.equal(page.get('logsView').hidden, true);
  assert.ok(
    page.messages.some(
      (message) => message.type === 'connectionForm' && message.session === 3 && message.request.type === 'ready',
    ),
  );
  const tell = (update: object, session = 3) => page.receive({ type: 'connectionForm', session, update });
  const { emptyDraft } =
    require('../../core/connections/connection-form') as typeof import('../../core/connections/connection-form');
  tell({ type: 'init', mode: 'add', draft: emptyDraft(), secret: false, profiles: [], sites: [] });
  assert.equal(page.parts('conn-row').length, 0, 'the lines wait while a store is picked');
  page.press('Loki');
  assert.match(page.said(), /^‹ All \| Loki/);
  assert.equal(page.parts('conn-row').length, 0, 'a form has no line, only its fields');
  // An answer meant for an earlier form is dropped.
  tell({ type: 'close' }, 2);
  assert.ok(page.button('Connect'));
  tell({ type: 'close', saved: 'local' });
  page.refresh(...connections, saved('local', 'local', 'loki'));
  assert.ok(
    page.messages.some((message) => message.type === 'connectionRead' && message.connectionId === 'local'),
    'its last hour is read without asking',
  );
  page.hear([activity('dd', hour()), activity('local', hour({ 58: [4, 0] }), { readAt: NOW })]);
  assert.match(page.said(), /Loki, 4 logs, no errors in the last hour/);
  assert.ok(page.part('conn-row')!.classList.contains('drawn'), 'its line draws itself in');
});

test('editing names the connection, and going back leaves the form', () => {
  const page = connectionsPage(saved('dd', 'prod', 'datadog'), saved('loki', 'local', 'loki'));
  page.hear([activity('dd', hour({ 5: [1, 0] })), activity('loki', hour())]);
  const connections = [saved('dd', 'prod', 'datadog'), saved('loki', 'local', 'loki')];
  const openForm = (session: number, connectionId: string) => {
    page.receive({ ...railSnapshot, connections, openConnectionForm: { session, title: 'Edit', connectionId } });
    const { emptyDraft } =
      require('../../core/connections/connection-form') as typeof import('../../core/connections/connection-form');
    const draft = { ...emptyDraft('loki'), label: 'local', url: 'http://localhost:3100' };
    page.receive({
      type: 'connectionForm',
      session,
      update: { type: 'init', mode: 'edit', draft, secret: false, profiles: [], sites: [] },
    });
  };
  openForm(4, 'loki');
  assert.match(page.said(), /^‹ All \| local \| Loki/);
  page.press('Remove connection');
  assert.deepEqual(page.last(), { type: 'removeConnection', connectionId: 'loki' });
  page.press('‹ All');
  assert.deepEqual(page.last(), { type: 'connectionForm', session: 4, request: { type: 'cancel' } });
  assert.equal(page.rows().length, 2);
  // Cancel is answered by the extension, back to the connection the form was opened from.
  openForm(5, 'loki');
  page.press('Cancel');
  assert.deepEqual(page.last(), { type: 'connectionForm', session: 5, request: { type: 'cancel' } });
  page.receive({ type: 'connectionForm', session: 5, update: { type: 'close' } });
  assert.match(page.said(), /Nothing read yet/);
  // A connection removed elsewhere while it is open goes back to the others.
  page.refresh(saved('dd', 'prod', 'datadog'));
  assert.equal(page.rows().length, 1);
});
