import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer, rail, railSnapshot } from '../../test/webview-harness';

test('stale source and run selections reset when their metadata disappears', () => {
  const { app, messages, receive } = viewer();
  app.state.selectedServer = 'terminal-1';
  app.state.selectedSession = 'run-1';
  app.bridge.pending = false;
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    servers: [],
    sessions: [],
    columns: [],
    columnFields: [],
    fields: [],
    page: 0,
    pages: 1,
    matched: 0,
  });
  assert.equal(app.state.selectedServer, '');
  assert.equal(app.state.selectedSession, '');
  assert.equal(messages.at(-1)?.type, 'snapshot', 'a follow-up snapshot removes the stale host-side filters');
});

test('the Sources rail lists each source with its status, and the runs of the selected one', () => {
  const { get, messages, receive, app } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive(railSnapshot);
  const view = rail(get);
  assert.equal(view.name(''), 'All sources');
  assert.equal(view.select('')!.attributes['aria-current'], 'true');
  assert.equal(view.name('task-build'), 'Task: build', 'a task is named by its task');
  assert.equal(view.select('api')!.querySelector('.rail-dot')!.className, 'rail-dot running');
  assert.equal(view.runs().length, 0, 'runs show under the selected source only');
  // A configured command that is not running can run again; a running one that Logline started can stop.
  view.actions('worker')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'run', serverId: 'worker' });
  view.actions('api')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'stop', serverId: 'api' });
  assert.deepEqual(
    view.actions('terminal-1').map((button) => button.attributes['aria-label']),
    ['Remove Terminal and its logs'],
    'a terminal Logline does not own cannot be stopped, only removed',
  );
  assert.equal(view.actions('api')[1].attributes['aria-label'], 'Stop and remove API');
  view.actions('task-build')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'removeSource', serverId: 'task-build' });
  view.select('worker')!.focus();
  get('railList').listeners.get('keydown')!({ key: 'Delete', preventDefault() {} });
  assert.deepEqual(
    plain(messages.at(-1)),
    { type: 'removeSource', serverId: 'worker' },
    'Delete removes the focused source',
  );
  assert.equal(get('railStopAll').hidden, false);
  get('railStopAll').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'stop' });

  view.select('api')!.listeners.get('click')!();
  assert.equal(app.state.selectedServer, 'api');
  const runs = view.runs();
  assert.deepEqual(
    runs.map((run) => run.children[0].textContent),
    ['All runs · 3', 'npm run done', 'npm run worker', 'npm run api'],
    'the newest run first',
  );
  const runRows = view.list.querySelectorAll('.run-option-row');
  runRows[2].querySelector('.run-stop')!.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'stop', serverId: 'api', sessionId: 'run-a' });
  assert.equal(runRows[0].querySelector('.run-stop'), undefined, 'a finished run has nothing to stop');

  view.select('task-build')!.listeners.get('click')!();
  // One command's runs are named by when they started; the command, here its task, is in the title.
  assert.match(view.runs()[1].title, /^Name\tTask: build/, 'a run without a command is named by its task');
});

test('the rail selects a run, moves with the arrow keys, and collapses to a strip of icons', () => {
  const { get, messages, receive, app, dom, savedStates } = viewer({ server: 'api' });
  receive(railSnapshot);
  const view = rail(get);
  view.runs()[1].listeners.get('click')!();
  assert.equal(app.state.selectedSession, 'done');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(rail(get).runs()[1].attributes['aria-current'], 'true');

  rail(get).select('')!.focus();
  get('railList').listeners.get('keydown')!({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(dom.activeElement, rail(get).select('api'));
  get('railList').listeners.get('keydown')!({ key: 'End', preventDefault() {} });
  assert.equal(dom.activeElement?.classList.contains('rail-focusable'), true);

  assert.equal(get('sourceRail').classList.contains('collapsed'), false);
  get('railToggle').listeners.get('click')!();
  assert.equal(get('sourceRail').classList.contains('collapsed'), true);
  assert.equal(get('railToggle').attributes['aria-expanded'], 'false');
  assert.equal(get('railToggle').attributes['aria-label'], 'Expand sources');
  assert.equal(savedStates.at(-1)?.rail, 'collapsed');
});

test('clicking the selected source again hides its runs, and again shows them', () => {
  const { get, receive, app } = viewer({ server: 'api' });
  receive(railSnapshot);
  assert.equal(rail(get).runs().length, 4, 'All runs and the source’s three runs');
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], 'true');
  rail(get).runs()[1].listeners.get('click')!();
  assert.equal(app.state.selectedSession, 'done');

  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(rail(get).runs().length, 0);
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], 'false');
  assert.equal(app.state.selectedServer, 'api', 'the source stays selected');
  assert.equal(app.state.selectedSession, '', 'a hidden run no longer narrows the logs');
  receive(railSnapshot);
  assert.equal(rail(get).runs().length, 0, 'a new snapshot keeps them hidden');

  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(rail(get).runs().length, 4);
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], 'true');

  // Hidden, then another source chosen and this one again: its runs show.
  rail(get).select('api')!.listeners.get('click')!();
  rail(get).select('terminal-1')!.listeners.get('click')!();
  assert.equal(rail(get).select('terminal-1')!.attributes['aria-expanded'], 'true');
  assert.equal(rail(get).select('api')!.attributes['aria-expanded'], undefined, 'only the selected source expands');
  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(rail(get).runs().length, 4);
  assert.equal(rail(get).select('')!.attributes['aria-expanded'], undefined, 'All sources has no runs to hide');
});

test('a connection source without its settings stays under Remote, offering to remove it', () => {
  const { get, messages, receive } = viewer({ server: 'conn:prod' });
  receive({
    ...railSnapshot,
    servers: [...railSnapshot.servers, { id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
    sessions: [
      {
        id: 'r1',
        serverId: 'conn:prod',
        server: 'Datadog · prod',
        command: 'All rows · last 15m',
        status: 'exited',
        startedAt: 1,
        sourceKind: 'remote',
      },
    ],
    connections: [],
  });
  const view = rail(get);
  const groups = view.list.children.map((child) =>
    child.classList.contains('rail-group') ? child.children[0].textContent : child.dataset.sourceId,
  );
  assert.ok(groups.indexOf('Remote') < groups.indexOf('conn:prod'), 'listed under Remote, not Local');
  assert.equal(
    view.select('conn:prod')!.querySelector('.rail-status')!.textContent,
    'Not connected · fetched logs kept',
  );
  assert.equal(get('railList').querySelectorAll('.rail-empty').length, 0);
  const run = view.runs().find((button) => button.dataset.runId === 'r1')!;
  assert.ok(run.classList.contains('stacked'), 'a fetched run shows its time on a line of its own');
  assert.equal(run.querySelector('.rail-name')!.textContent, 'All rows · last 15m');
  view.actions('conn:prod')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'removeSource', serverId: 'conn:prod' });
});

test('a rail collapsed or opened by hand stays that way', () => {
  assert.equal(viewer({ rail: 'collapsed' }).get('sourceRail').classList.contains('collapsed'), true);
  assert.equal(viewer({ rail: 'open' }).get('sourceRail').classList.contains('collapsed'), false);
});

test('an agent with sessions in the folder is offered under Local, to show or to stop offering', () => {
  const { get, messages, receive } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive({ ...railSnapshot, servers: [], agentHints: [{ agent: 'claude-code', label: 'Claude Code', sessions: 3 }] });
  const groups = get('railList')
    .querySelectorAll('.rail-group-label')
    .map((label) => label.textContent);
  assert.deepEqual(groups, ['Local', 'Remote'], 'Local is listed for the offer alone, and Remote always');
  const [hint] = get('railList').querySelectorAll('.rail-hint');
  assert.ok(hint, 'the offer is a row');
  const select = hint.querySelectorAll('.rail-select')[0];
  assert.equal(select.querySelectorAll('.rail-name')[0].textContent, 'Claude Code');
  assert.equal(select.querySelectorAll('.rail-status')[0].textContent, '3 sessions in this folder');
  assert.equal(select.querySelectorAll('.rail-hint-show')[0].textContent, 'Show');
  assert.match(select.title, /Read on this machine only/);
  select.listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'agentHint', action: 'show', agent: 'claude-code' });
  const dismiss = hint.querySelectorAll('.rail-hint-dismiss')[0];
  assert.equal(dismiss.attributes['aria-label'], 'Stop offering Claude Code sessions in this folder');
  dismiss.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'agentHint', action: 'dismiss', agent: 'claude-code' });

  receive({ ...railSnapshot, servers: [] });
  assert.equal(get('railList').querySelectorAll('.rail-hint').length, 0, 'gone once it is not offered');
});

test('the rail lists connections with what they are doing, and offers to add one', () => {
  const { get, messages, receive } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive({ ...railSnapshot, connections: [] });
  assert.ok(
    get('railList')
      .querySelectorAll('.rail-group-label')
      .some((label) => label.textContent === 'Remote'),
    'the Remote heading is always there',
  );
  assert.equal(get('railList').querySelectorAll('.rail-add').length, 1, 'with its + beside it');
  assert.equal(get('railList').querySelectorAll('.rail-info').length, 0);
  const [empty] = get('railList').querySelectorAll('.rail-empty-add');
  assert.equal(empty.textContent, '+ Connect a log service, CI, or database');
  assert.equal((empty as unknown as { id: string }).id, 'railAddConnection', 'the tour and Show me point at it');
  assert.match(empty.title, /^Search Datadog/, 'what a connection is shows on hover');
  empty.listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'addConnection' });

  const connection = {
    id: 'pg',
    sourceId: 'conn:pg',
    label: 'Postgres · orders',
    type: 'postgres',
    mapped: true,
    sql: true,
    watching: [],
    agents: true,
    tailing: true,
    last: { sessionId: 's', kind: 'tail', running: true, fetched: 12, kept: 12, local: [], at: 0 },
  };
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'conn:pg', label: 'Postgres · orders', status: 'idle', activeSessions: 0 },
    ],
    connections: [connection],
  });
  const view = rail(get);
  assert.equal(view.name('conn:pg'), 'Postgres · orders');
  assert.equal(view.select('conn:pg')!.querySelector('.rail-status')!.textContent, 'Tailing · 12 rows');
  assert.ok(view.select('conn:pg')!.querySelector('.rail-agents'), 'agents may fetch from it');
  assert.equal(get('railList').querySelectorAll('.rail-empty').length, 0);
  assert.equal(get('railList').querySelectorAll('.rail-add').length, 1, 'with a connection, + adds another');
  // A database leads with SQL, shown without pointing at the row.
  const [sql] = view.select('conn:pg')!.parentElement!.querySelectorAll('.rail-text-action');
  assert.equal(sql.textContent, 'SQL');
  sql.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionSql', connectionId: 'pg' });
  view.actions('conn:pg')[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionTail',
    connectionId: 'pg',
    query: 'timeout',
    enabled: false,
  });
  view.actions('conn:pg')[1].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'editConnection', connectionId: 'pg' });
  view.actions('conn:pg')[2].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'removeConnection', connectionId: 'pg' });
  receive({ ...railSnapshot, connections: [{ ...connection, tailing: false, last: undefined, mapped: false }] });
  assert.equal(rail(get).select('conn:pg')!.querySelector('.rail-status')!.textContent, 'No log table · SQL only');
});

test('run times in the rail follow the display time zone, and an unknown zone falls back', () => {
  const { get, receive } = viewer();
  const startedAt = Date.UTC(2026, 10, 4, 12, 30);
  const clock = (timeZone?: string) =>
    new Date(startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone });
  const show = (timezone: string) =>
    receive({
      ...railSnapshot,
      generation: 2,
      timezone,
      sessions: railSnapshot.sessions.map((session) => ({ ...session, startedAt })),
    });
  show('Asia/Tokyo');
  // Choosing the source shows its runs; clicking it while it is selected would hide them.
  if (rail(get).select('api')!.attributes['aria-current'] !== 'true')
    rail(get).select('api')!.listeners.get('click')!({});
  show('Asia/Tokyo');
  const text = () => rail(get).runs()[1].querySelector('.rail-meta')!.textContent;
  assert.ok(text().includes(clock('Asia/Tokyo')), text());
  show('America/New_York');
  assert.ok(text().includes(clock('America/New_York')), text());
  show('Not/AZone');
  assert.ok(text().includes(clock()), text());
});

test('Copy filtered results follows the source and run chosen in the rail', () => {
  const { get, receive } = viewer({ server: '', query: '', levels: undefined });
  receive({ ...railSnapshot });
  assert.equal(get('copyResults').hidden, true);
  rail(get).select('api')!.listeners.get('click')!({});
  assert.equal(get('copyResults').hidden, false);
  rail(get).select('')!.listeners.get('click')!({});
  assert.equal(get('copyResults').hidden, true);
});

test('an agent session shows what it did on its second line, under the agent icon', () => {
  const { get, receive } = viewer({ server: 'agent:claude-code' });
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:claude-code', label: 'Claude Code', status: 'running', activeSessions: 1, kind: 'agent' },
    ],
    sessions: [
      {
        id: 'c1',
        serverId: 'agent:claude-code',
        server: 'Claude Code',
        command: 'Fix the checkout 500',
        status: 'running',
        startedAt: 1,
        sourceKind: 'agent',
        cwd: '/work/shop',
        detail: '2h 14m · 3 tools · 1 failed',
        tooltip: 'Tokens\t1.0k in · 100 out · 41.1M cached\nModel\tclaude-opus-5-5',
      },
    ],
  });
  const view = rail(get);
  assert.ok(view.row('agent:claude-code'), 'listed as a source');
  const run = view.runs().find((button) => button.dataset.runId === 'c1')!;
  assert.ok(run.classList.contains('stacked'));
  assert.equal(run.querySelector('.rail-name')!.textContent, 'Fix the checkout 500');
  assert.match(run.querySelector('.rail-status')!.textContent!, /2h 14m · 3 tools · 1 failed$/);
  assert.equal(
    run.title,
    'Status\trunning\nTokens\t1.0k in · 100 out · 41.1M cached\nModel\tclaude-opus-5-5\nFolder\t/work/shop',
    'the tooltip says only what the row does not',
  );
});

test('an agent session read again from its start shows its tokens once they are read', () => {
  const { get, receive } = viewer({ server: 'agent:claude-code' });
  const snapshot = (detail?: string, tooltip?: string) => ({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:claude-code', label: 'Claude Code', status: 'exited', activeSessions: 0, kind: 'agent' },
    ],
    sessions: [
      {
        id: 'c1',
        serverId: 'agent:claude-code',
        server: 'Claude Code',
        command: 'Fix the checkout 500',
        status: 'exited',
        startedAt: 1,
        sourceKind: 'agent',
        ...(detail ? { detail } : {}),
        ...(tooltip ? { tooltip } : {}),
      },
    ],
  });
  // Its first lines are read before the replies that count its tokens.
  receive(snapshot('1s', 'Model\tclaude-opus-5-5'));
  receive(snapshot('3s · 1 tool', 'Tokens\t10 in · 20 out\nModel\tclaude-opus-5-5'));
  const run = rail(get)
    .runs()
    .find((button) => button.dataset.runId === 'c1')!;
  assert.match(run.querySelector('.rail-status')!.textContent!, /3s · 1 tool$/);
  assert.equal(run.title, 'Status\texited\nTokens\t10 in · 20 out\nModel\tclaude-opus-5-5');
});

test("an agent's sessions are listed newest first, whatever order they first logged in", () => {
  const { get, receive } = viewer({ server: 'agent:claude-code' });
  const session = (id: string, startedAt: number) => ({
    id,
    serverId: 'agent:claude-code',
    server: 'Claude Code',
    command: id,
    status: 'exited',
    startedAt,
    sourceKind: 'agent',
  });
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:claude-code', label: 'Claude Code', status: 'exited', activeSessions: 0, kind: 'agent' },
    ],
    sessions: [session('middle', 2), session('oldest', 1), session('newest', 3)],
  });
  assert.deepEqual(
    rail(get)
      .runs()
      .map((button) => button.dataset.runId)
      .filter(Boolean),
    ['newest', 'middle', 'oldest'],
  );
});

test('an agent session, and its agent, can be read again from the start', () => {
  const { get, messages, receive } = viewer({ server: 'agent:codex' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  receive({
    ...railSnapshot,
    servers: [
      ...railSnapshot.servers,
      { id: 'agent:codex', label: 'Codex', status: 'exited', activeSessions: 0, kind: 'agent' },
    ],
    sessions: [
      {
        id: 'x1',
        serverId: 'agent:codex',
        server: 'Codex',
        command: 'Add retries',
        status: 'exited',
        startedAt: 1,
        sourceKind: 'agent',
      },
    ],
  });
  const view = rail(get);
  const source = view.actions('agent:codex');
  assert.deepEqual(
    source.map((button) => button.attributes['aria-label']),
    ["Read Codex's sessions again from their start", 'Remove Codex and its logs'],
  );
  source[0].listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'reloadAgentSessions', serverId: 'agent:codex' });
  const [row] = view.list.querySelectorAll('.run-option-row');
  row.querySelector('.run-reload')!.listeners.get('click')!({ stopPropagation() {} });
  assert.deepEqual(plain(messages.at(-1)), { type: 'reloadAgentSessions', sessionId: 'x1' });
  assert.ok(row.querySelector('.run-remove'), 'a finished session can still be removed');
});
