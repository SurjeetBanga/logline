import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serviceOf, soleService, withService } from './connection-bar';
import { runInContext } from 'node:vm';
import { viewer, rail, railSnapshot } from '../../test/webview-harness';

test('serviceOf reads the service a query names, a quoted name or a group as one value', () => {
  assert.equal(serviceOf('level:error'), '');
  assert.equal(serviceOf('level:error service:checkout'), 'checkout');
  assert.equal(serviceOf('service:"payments api" level:error'), 'payments api');
  assert.equal(serviceOf('service:(checkout OR payments) level:error'), '(checkout OR payments)');
});

test('withService replaces every service term, a group included, or removes them', () => {
  assert.equal(withService('level:error service:checkout', 'billing'), 'level:error service:billing');
  assert.equal(withService('level:error', 'payments api'), 'level:error service:"payments api"');
  assert.equal(
    withService('service:(checkout OR payments) @http.status_code:500', 'billing'),
    '@http.status_code:500 service:billing',
  );
  assert.equal(withService('service:(a OR (b OR c)) x', ''), 'x');
  assert.equal(withService('level:error service:checkout', ''), 'level:error');
  // Before the summary the search ends in, whose parentheses are not a group.
  assert.equal(withService('service:a | p95(ms)', 'b'), 'service:b | p95(ms)');
  assert.equal(withService('service:a | count', ''), '| count');
  assert.equal(soleService('service:a | p95(ms)'), 'a');
});

test('withService keeps the terms after a group that is never closed, and ignores parentheses in quotes', () => {
  assert.equal(
    withService('service:(checkout OR payments @http.status_code:500 env:prod', 'billing'),
    'OR payments @http.status_code:500 env:prod service:billing',
  );
  assert.equal(withService('service:("a)" OR b) env:prod', 'billing'), 'env:prod service:billing');
  assert.equal(withService('service:(a OR "b)" OR c) env:prod', ''), 'env:prod');
});

test('soleService is the one name a query searches, and undefined when it may search more', () => {
  assert.equal(soleService('level:error service:checkout'), 'checkout');
  assert.equal(soleService('service:"payments api"'), 'payments api', 'a quoted name is a name, spaces and all');
  assert.equal(soleService('service:"check*"'), 'check*', 'quoted, `*` is part of the name');
  assert.equal(soleService('level:error'), undefined);
  assert.equal(soleService('service:check*'), undefined);
  assert.equal(soleService('service:(checkout OR payments)'), undefined);
  assert.equal(soleService('service:checkout OR service:payments'), undefined);
  assert.equal(soleService('level:error OR service:checkout'), undefined);
  assert.equal(soleService('NOT service:checkout'), undefined);
  assert.equal(soleService('-service:checkout'), undefined);
  assert.equal(soleService('service:checkout -service:payments'), undefined);
  assert.equal(soleService('(service:checkout level:error)'), undefined);
});

test('a saved range the panel does not offer falls back to the last hour', () => {
  assert.equal(viewer({ range: '2h' }).app.state.connectionRange, '1h');
  assert.equal(viewer({ range: '7d' }).app.state.connectionRange, '7d');
});

test('a selected connection shows its range, Run, Tail and Run SQL, with the SQL a filter becomes', () => {
  const { get, app, receive, messages, timers, savedStates } = viewer({ server: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'app',
    sourceId: 'conn:app',
    label: 'SQLite · app',
    type: 'sqlite',
    mapped: true,
    sql: true,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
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
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [
        { id: 'api', label: 'API', status: 'idle', activeSessions: 0 },
        { id: 'conn:app', label: 'SQLite · app', status: 'idle', activeSessions: 0 },
      ],
      sessions: [],
      connections: [connection],
      ...extra,
    });
  snapshot({});
  assert.equal(get('connectionBar').hidden, true, 'hidden until a connection is the source');
  // A connection just added is selected from the editor. The snapshot that asks for it was built for the previous
  // source, so it is not rendered: the next one, for the connection, is.
  const before = messages.length;
  snapshot({ applySource: 'conn:app', events: [{ id: 7, level: 'info', message: 'from the previous source' }] });
  assert.equal(app.state.selectedServer, 'conn:app');
  assert.notEqual(app.table.events[0]?.message, 'from the previous source');
  assert.equal(plain(messages.slice(before).find((message) => message.type === 'snapshot'))?.serverId, 'conn:app');
  snapshot({});
  assert.equal(get('connectionBar').hidden, false);
  assert.equal(get('empty').textContent, 'Choose a range and press Run to fetch rows from SQLite · app.');
  assert.equal(get('connectionResult').textContent, 'Choose a range and press Run. Nothing is fetched until you do.');
  assert.equal(
    messages.some((message) => message.type === 'connectionFetch'),
    false,
    'nothing runs on its own',
  );
  // The preview of the SQL the filter becomes is asked for after a pause.
  [...timers.values()].at(-1)!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionPreview',
    connectionId: 'app',
    query: 'timeout',
    range: '1h',
  });
  receive({
    type: 'connectionPreview',
    connectionId: 'app',
    query: 'timeout',
    range: '1h',
    statement: 'SELECT * FROM "app_logs" WHERE …',
    local: ['/time.?out/'],
  });
  assert.equal(
    get('connectionPreview').textContent,
    'Runs as: SELECT * FROM "app_logs" WHERE … · Filtered locally: /time.?out/',
  );
  // A preview for an older filter is ignored.
  receive({ type: 'connectionPreview', connectionId: 'app', query: 'old', range: '1h', statement: 'stale', local: [] });
  assert.match(get('connectionPreview').textContent, /^Runs as: SELECT/);
  get('connectionRange').value = '24h';
  get('connectionRange').listeners.get('change')!();
  assert.equal(app.state.connectionRange, '24h');
  assert.equal(savedStates.at(-1)?.range, '24h');
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionFetch',
    connectionId: 'app',
    query: 'timeout',
    range: '24h',
  });
  get('connectionTail').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionTail',
    connectionId: 'app',
    query: 'timeout',
    enabled: true,
  });
  // A filter typed without pressing Enter is applied before Run searches, not left out.
  get('search').value = 'level:error';
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionFetch',
    connectionId: 'app',
    query: 'timeout level:error',
    range: '24h',
  });
  assert.equal(get('search').value, '', 'and becomes a chip');
  // One that is not finished stops Run and says why.
  const sent = messages.length;
  get('search').value = 'service:"api';
  get('connectionRun').listeners.get('click')!();
  get('connectionTail').listeners.get('click')!();
  assert.equal(messages.length, sent, 'nothing is searched');
  assert.equal(get('searchError').hidden, false);
  get('search').value = '';
  app.search.setQuery('timeout', true);
  get('connectionSql').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionSql', connectionId: 'app' });
  const last = {
    sessionId: 's',
    kind: 'fetch',
    running: false,
    fetched: 500,
    kept: 12,
    total: 4800,
    elapsedMs: 38,
    local: [],
    at: 0,
  };
  snapshot({ connections: [{ ...connection, last }] });
  assert.equal(
    get('connectionResult').textContent,
    'Fetched 500 of 4,800 rows · 12 match the filter · database 38 ms · read-only',
  );
  snapshot({ connections: [{ ...connection, last: { ...last, running: true } }] });
  assert.equal(get('connectionResult').textContent, 'Fetching…');
  assert.equal(get('connectionRun').disabled, false, 'Run replaces a search that is running');
  assert.match(get('connectionRun').title, /^Stop the search that is running/);
  snapshot({ connections: [{ ...connection, last: { ...last, running: true, firstMs: 300, kept: 200 } }] });
  assert.equal(get('connectionResult').textContent, 'Showing the newest 200 rows · reading the rest…');
  snapshot({ connections: [{ ...connection, last: { ...last, processMs: 9, firstMs: 300 } }] });
  assert.equal(
    get('connectionResult').textContent,
    'Fetched 500 of 4,800 rows · 12 match the filter · database 38 ms · shown in 9 ms · first rows after 300 ms · read-only',
  );
  snapshot({ connections: [{ ...connection, last: { ...last, partial: 'One node did not answer.' } }] });
  assert.match(get('connectionResult').textContent!, /^One node did not answer\. Fetched 500 of 4,800 rows/);
  assert.equal(get('connectionResult').classList.contains('connection-error'), false);
  snapshot({ connections: [{ ...connection, last: { ...last, error: 'no such table: app_logs' } }] });
  assert.equal(get('connectionResult').textContent, 'Failed: no such table: app_logs');
  assert.equal(get('connectionResult').classList.contains('connection-error'), true);
  snapshot({
    connections: [
      {
        ...connection,
        tailing: true,
        tail: { query: 'timeout', native: false },
        last: { ...last, kind: 'tail', running: true, kept: 3, query: 'timeout' },
      },
    ],
  });
  assert.equal(get('connectionTail').textContent, 'Stop tail');
  assert.equal(get('connectionTail').attributes['aria-pressed'], 'true');
  assert.equal(get('connectionResult').textContent, 'Tailing timeout · 3 rows');
  assert.equal(get('connectionRun').disabled, false, 'a tail does not block a search');
  get('connectionTail').listeners.get('click')!();
  assert.equal(plain(messages.at(-1)).enabled, false, 'a tail of this filter stops');
  // A tail of another filter is followed by one of the filter typed now.
  snapshot({
    connections: [
      {
        ...connection,
        tailing: true,
        tail: { query: '', native: false },
        last: { ...last, kind: 'tail', running: true, kept: 3, query: '' },
      },
    ],
  });
  assert.equal(get('connectionTail').textContent, 'Tail this filter');
  assert.equal(get('connectionResult').textContent, 'Tailing all logs · 3 rows');
  get('connectionTail').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionTail',
    connectionId: 'app',
    query: 'timeout',
    enabled: true,
  });
  // A search run while tailing becomes the latest result; the tail still follows what it followed.
  snapshot({ connections: [{ ...connection, tailing: true, tail: { query: '', native: false }, last }] });
  assert.equal(get('connectionTail').textContent, 'Tail this filter');
  snapshot({ connections: [{ ...connection, last: { ...last, kind: 'tail', running: false, kept: 3 } }] });
  assert.equal(get('connectionResult').textContent, 'Tail of all logs stopped · 3 rows');
  // The filter was what Run searched, so the rows it kept match it: something else hides them.
  assert.equal(get('empty').textContent, 'No matching rows. Change the filter or the range and press Run.');
  // A search just run is selected with its source, so earlier runs' rows do not mix in.
  const run = {
    id: 'run-2',
    serverId: 'conn:app',
    server: 'SQLite · app',
    command: 'level:error · last 1h',
    status: 'exited',
    startedAt: 1,
    sourceKind: 'remote',
  };
  snapshot({ applySource: 'conn:app', applyRun: 'run-2', sessions: [run] });
  assert.equal(app.state.selectedSession, 'run-2');
  snapshot({ sessions: [run] });
  assert.equal(app.state.selectedSession, 'run-2');
  assert.ok(
    rail(get)
      .runs()
      .some((button) => button.querySelector('.rail-name')?.textContent === 'level:error · last 1h'),
  );
  // Without a mapped table, Run asks for SQL.
  snapshot({ connections: [{ ...connection, mapped: false }] });
  assert.equal(get('connectionResult').textContent, 'No log table is mapped. Use Run SQL to query it.');
  assert.equal(get('connectionPreview').textContent, '');
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionSql', connectionId: 'app' });
  // Any other source hides the bar again.
  rail(get).select('api')!.listeners.get('click')!();
  assert.equal(app.state.selectedServer, 'api');
  assert.equal(get('connectionBar').hidden, true);
});

test('a Datadog connection offers Open link instead of Run SQL, and speaks of logs', () => {
  const { get, receive, messages, timers } = viewer({ server: 'conn:prod', query: 'level:error' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'prod',
    sourceId: 'conn:prod',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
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
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      ...extra,
    });
  snapshot({ connections: [connection] });
  assert.equal(get('connectionBar').hidden, false);
  assert.equal(get('connectionSql').hidden, true);
  assert.equal(get('connectionLink').hidden, false);
  assert.equal(get('empty').textContent, 'Choose a range and press Run to fetch logs from Datadog · prod.');
  [...timers.values()].at(-1)!();
  receive({
    type: 'connectionPreview',
    connectionId: 'prod',
    query: 'level:error',
    range: '1h',
    statement: 'status:(error)',
    local: [],
  });
  assert.equal(get('connectionPreview').textContent, 'Datadog search: status:(error)');
  get('connectionLink').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionLink', connectionId: 'prod' });
  const last = { sessionId: 's', kind: 'fetch', running: false, fetched: 1, kept: 1, local: [], at: 0, elapsedMs: 80 };
  snapshot({ connections: [{ ...connection, last }] });
  assert.equal(get('connectionResult').textContent, 'Fetched 1 log · Datadog 80 ms · read-only');
});

test('a connection says whether agents may query it, and the button asks to change that', () => {
  const { get, receive, messages } = viewer({ server: 'conn:prod', query: '' });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'prod',
    sourceId: 'conn:prod',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    watching: [],
    agents: false,
    tailing: false,
  };
  const snapshot = (agents: boolean) =>
    receive({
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
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:prod', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      connections: [{ ...connection, agents }],
    });
  snapshot(false);
  assert.equal(get('connectionAgents').textContent, 'Allow agents');
  assert.equal(get('connectionAgents').attributes['aria-pressed'], 'false');
  get('connectionAgents').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionAgents', connectionId: 'prod', enabled: true });
  snapshot(true);
  assert.equal(get('connectionAgents').textContent, 'Agents allowed');
  get('connectionAgents').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionAgents', connectionId: 'prod', enabled: false });
});

test('a Datadog connection lists its services to choose one, and can send a query in Datadog syntax', () => {
  const { get, receive, messages, timers, savedStates, runtime, app } = viewer({
    server: 'conn:dd',
    query: 'level:error',
  });
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const connection = {
    id: 'dd',
    sourceId: 'conn:dd',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown> = {}) =>
    receive({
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
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:dd', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      connections: [connection],
      ...extra,
    });
  snapshot();
  assert.equal(get('connectionServiceLabel').hidden, false);
  assert.equal(get('connectionSyntax').hidden, false);
  const asked = messages.filter((message) => message.type === 'connectionServices');
  assert.deepEqual(plain(asked), [{ type: 'connectionServices', connectionId: 'dd', range: '1h' }]);
  snapshot();
  assert.equal(
    messages.filter((message) => message.type === 'connectionServices').length,
    1,
    'the list is not asked for again while it is fresh',
  );
  // A failed list is asked for again after a short wait, not the five minutes a list stands.
  receive({ type: 'connectionServices', connectionId: 'dd', range: '1h', services: [], error: 'rate limit' });
  assert.match(get('connectionService').title, /^Could not list services: rate limit/);
  // The panel's own clock moves on 31 s.
  runInContext('Date.now = ((now) => () => now() + 31000)(Date.now)', runtime);
  snapshot();
  assert.equal(messages.filter((message) => message.type === 'connectionServices').length, 2);
  receive({
    type: 'connectionServices',
    connectionId: 'dd',
    range: '1h',
    services: [
      { name: 'checkout', count: 1200 },
      { name: 'payments api', count: 4 },
    ],
  });
  const service = get('connectionService');
  const list = get('connectionServices');
  const key = (name: string) => service.listeners.get('keydown')!({ key: name, preventDefault() {} });
  const items = () => list.children.map((item) => item.children.map((part) => part.textContent).join(' · '));
  const type = (value: string) => {
    service.value = value;
    service.listeners.get('input')!({ inputType: 'insertText' });
  };
  assert.equal(list.hidden, true, 'the list opens only while the box has focus');
  // Focus empties the box and opens the whole list, by how many logs; typing narrows it.
  service.listeners.get('focus')!();
  assert.equal(service.value, '');
  assert.equal(service.placeholder, 'Any service');
  assert.equal(list.hidden, false);
  assert.equal(service.attributes['aria-expanded'], 'true');
  assert.deepEqual(items(), ['checkout · 1,200 logs', 'payments api · 4 logs']);
  type('API');
  assert.deepEqual(items(), ['payments api · 4 logs']);
  type('nothing like it');
  assert.equal(list.hidden, true);
  assert.equal(service.attributes['aria-expanded'], 'false');
  // The arrow keys move through the list, and Up from the first service goes back to what was typed.
  type('');
  key('ArrowDown');
  assert.equal(service.attributes['aria-activedescendant'], 'connectionService-0');
  assert.equal(list.children[0].attributes['aria-selected'], 'true');
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(service.attributes['aria-activedescendant'], 'connectionService-0', 'Down from the last wraps');
  key('ArrowUp');
  assert.equal(service.attributes['aria-activedescendant'], undefined);
  key('ArrowUp');
  assert.equal(service.attributes['aria-activedescendant'], 'connectionService-1', 'Up from the text wraps');
  // Enter picks the highlighted service, not the text typed, and closes the list.
  type('pay');
  key('ArrowDown');
  key('Enter');
  assert.equal(get('search').value, 'level:error service:"payments api"');
  assert.equal(list.hidden, true);
  // A click picks a service; pressing it keeps focus in the box.
  type('c');
  let kept = false;
  list.listeners.get('mousedown')!({ preventDefault: () => (kept = true) });
  assert.equal(kept, true);
  list.listeners.get('click')!({ target: list.children[0] });
  assert.equal(get('search').value, 'level:error service:checkout');
  service.listeners.get('blur')!();
  assert.equal(list.hidden, true);
  service.listeners.get('focus')!();
  // Choosing a service puts it in the filter, in place of any other; a name typed in any case finds it.
  service.value = 'payments api';
  service.listeners.get('change')!();
  assert.equal(get('search').value, 'level:error service:"payments api"');
  service.listeners.get('blur')!();
  assert.equal(service.value, 'payments api', 'the box shows the service chosen');
  service.listeners.get('focus')!();
  assert.equal(service.placeholder, 'payments api', 'the service chosen stays visible while searching');
  service.value = 'CHECKOUT';
  key('Enter');
  assert.equal(get('search').value, 'level:error service:checkout');
  // Leaving the box without choosing keeps the service.
  service.listeners.get('focus')!();
  service.value = 'chec';
  key('Escape');
  // Leaving the box fires a change for what it holds before blur.
  service.listeners.get('change')!();
  service.listeners.get('blur')!();
  assert.equal(service.value, 'checkout');
  assert.equal(get('search').value, 'level:error service:checkout');
  // Part of a name, left as Run is clicked, chooses nothing.
  service.listeners.get('focus')!();
  service.value = 'pay';
  service.listeners.get('change')!();
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:checkout');
  // A service chosen with Enter keeps the box for more typing, which a refresh leaves alone.
  service.listeners.get('focus')!();
  service.value = 'payments api';
  key('Enter');
  assert.equal(get('search').value, 'level:error service:"payments api"');
  service.value = 'che';
  snapshot();
  assert.equal(service.value, 'che', 'typing after a choice is not overwritten');
  service.value = 'checkout';
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:checkout');
  // Escape puts back a service whose case differs from the listed name, and the change that follows keeps it.
  app.search.setQuery('level:error service:Checkout', true);
  service.listeners.get('focus')!();
  service.value = 'pay';
  service.listeners.get('input')!({ inputType: 'insertText' });
  key('Escape');
  service.listeners.get('change')!();
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:Checkout');
  // Focus that comes back with the window leaves what is typed alone.
  service.listeners.get('focus')!();
  service.value = 'paym';
  service.listeners.get('input')!({ inputType: 'insertText' });
  service.listeners.get('focus')!();
  assert.equal(service.value, 'paym');
  // Enter that ends an input method's composition chooses nothing.
  service.listeners.get('keydown')!({ key: 'Enter', isComposing: true, preventDefault() {} });
  assert.equal(get('search').value, 'level:error service:Checkout');
  key('Enter');
  assert.equal(get('search').value, 'level:error service:paym');
  service.value = 'payments api';
  key('Enter');
  assert.equal(get('search').value, 'level:error service:"payments api"');
  service.listeners.get('blur')!();
  // Enter in a box only emptied by focus keeps the service.
  service.listeners.get('focus')!();
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error service:"payments api"');
  // A box cleared by hand and left chooses any service, as does its clear button.
  service.listeners.get('focus')!();
  service.value = 'x';
  service.listeners.get('input')!({ inputType: 'insertText' });
  service.value = '';
  service.listeners.get('input')!({ inputType: 'deleteContentBackward' });
  // Chromium fires no change here: the box was empty when focused.
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error');
  assert.equal(service.value, '');
  app.search.setQuery('level:error service:checkout', true);
  service.listeners.get('focus')!();
  service.listeners.get('input')!({ inputType: 'deleteContent' });
  service.listeners.get('search')!();
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error');
  // Enter in a box cleared by hand chooses any service.
  app.search.setQuery('level:error service:checkout', true);
  service.listeners.get('focus')!();
  service.value = 'c';
  service.listeners.get('input')!({ inputType: 'insertText' });
  service.value = '';
  service.listeners.get('input')!({ inputType: 'deleteContentBackward' });
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error');
  assert.equal(service.value, '');
  // A filter typed but not entered is kept when a service is chosen.
  get('search').value = 'level:warn';
  service.listeners.get('focus')!();
  service.value = 'checkout';
  key('Enter');
  service.listeners.get('blur')!();
  assert.equal(get('search').value, 'level:error level:warn service:checkout');
  app.search.setQuery('level:error', true);
  // Datadog syntax starts from what the filter became, and Run and Tail send it as typed.
  [...timers.values()].at(-1)!();
  const preview = plain(messages.filter((message) => message.type === 'connectionPreview').at(-1));
  receive({ ...preview, statement: 'status:(error)', local: [] });
  get('connectionSyntax').listeners.get('click')!();
  assert.equal(get('connectionSyntax').attributes['aria-pressed'], 'true');
  assert.equal(get('connectionNative').hidden, false);
  assert.equal(get('connectionNative').value, 'status:(error)');
  get('connectionNative').value = 'service:checkout @http.status_code:>=500';
  get('connectionNative').listeners.get('input')!();
  assert.deepEqual(plain(savedStates.at(-1)?.native), {
    datadog: { query: 'service:checkout @http.status_code:>=500', on: true },
  });
  assert.equal(get('connectionService').value, 'checkout', 'the list shows the service the Datadog query names');
  // A service left in the filter would hide every row of the one the Datadog query asks for, so Run drops it.
  get('search').value = 'service:billing';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('connectionRun').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), {
    type: 'connectionFetch',
    connectionId: 'dd',
    query: 'level:error',
    native: 'service:checkout @http.status_code:>=500',
    range: '1h',
  });
  get('connectionTail').listeners.get('click')!();
  assert.equal(plain(messages.at(-1)).native, 'service:checkout @http.status_code:>=500');
  // A tail of the filter is followed by one of the Datadog query.
  snapshot({
    connections: [
      {
        ...connection,
        tailing: true,
        tail: { query: 'level:error', native: false },
        last: {
          sessionId: 's',
          kind: 'tail',
          running: true,
          fetched: 0,
          kept: 0,
          local: [],
          at: 0,
          query: 'level:error',
        },
      },
    ],
  });
  assert.equal(get('connectionTail').textContent, 'Tail this filter');
  get('connectionSyntax').listeners.get('click')!();
  assert.equal(get('connectionNative').hidden, true);
  assert.equal(get('connectionTail').textContent, 'Stop tail');
});

test('with Datadog syntax on, an empty table counts the logs a run fetched that the filter hides', () => {
  const { get, receive, messages, app } = viewer({ server: 'conn:dd', query: 'level:error' });
  const connection = {
    id: 'dd',
    sourceId: 'conn:dd',
    type: 'datadog',
    label: 'Datadog · prod',
    mapped: true,
    sql: false,
    agents: false,
    tailing: false,
  };
  const snapshot = (extra: Record<string, unknown> = {}) =>
    receive({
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
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      servers: [{ id: 'conn:dd', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }],
      sessions: [],
      connections: [connection],
      ...extra,
    });
  const last = { sessionId: 's', kind: 'fetch', running: false, fetched: 5, kept: 5, local: [], at: 0, native: false };
  snapshot({ connections: [{ ...connection, last }] });
  // The filter was what Run searched, so the rows it kept match it: something else hides them.
  assert.equal(get('empty').textContent, 'No matching rows. Change the filter or the range and press Run.');
  // That stays so once Datadog syntax is on: the run on show still sent the filter.
  get('connectionSyntax').listeners.get('click')!();
  snapshot({ connections: [{ ...connection, last }] });
  assert.equal(get('empty').textContent, 'No matching rows. Change the filter or the range and press Run.');
  snapshot({ connections: [{ ...connection, last: { ...last, native: true } }] });
  assert.equal(
    get('empty').textContent,
    '5 logs fetched, but none match the filter level:error. Clear or change the filter to see them.',
  );
  // A wildcard may match the service the Datadog query names, so Run keeps it.
  get('connectionNative').value = 'service:checkout';
  get('connectionNative').listeners.get('input')!();
  get('search').value = 'service:check*';
  get('search').listeners.get('keydown')!({ key: 'Enter', preventDefault() {} });
  get('connectionRun').listeners.get('click')!();
  assert.equal(JSON.parse(JSON.stringify(messages.at(-1))).query, 'level:error service:check*');
  const sent = (filter: string, datadog: string) => {
    get('connectionNative').value = datadog;
    get('connectionNative').listeners.get('input')!();
    app.search.setQuery(filter, true);
    get('connectionRun').listeners.get('click')!();
    return JSON.parse(JSON.stringify(messages.at(-1))).query as string;
  };
  // A quoted name with a space is one name, so a filter for another service is dropped.
  assert.equal(sent('service:"payments api"', 'service:checkout'), '');
  assert.equal(sent('service:billing', 'service:"payments api"'), '');
  // With OR or NOT on either side the filter may still match, so it is kept whole.
  assert.equal(sent('service:billing OR service:checkout', 'service:checkout'), 'service:billing OR service:checkout');
  assert.equal(sent('level:error OR service:billing', 'service:checkout'), 'level:error OR service:billing');
  assert.equal(sent('service:payments', 'service:checkout OR service:payments'), 'service:payments');
  assert.equal(sent('service:billing', 'NOT service:checkout'), 'service:billing');
  // The filter matches part of a value, ignoring case, so a name the sent one contains is kept.
  assert.equal(sent('service:Checkout', 'service:checkout-api'), 'service:Checkout');
});

test('a filter that cannot be translated leaves no earlier statement to start a native query from', () => {
  const { app, get, receive } = viewer({ server: 'conn:dd', query: '', levels: undefined });
  const connection = {
    id: 'dd',
    sourceId: 'conn:dd',
    label: 'Datadog · prod',
    type: 'datadog',
    mapped: true,
    sql: false,
    watching: [],
    tailing: false,
  };
  const servers = [{ id: 'conn:dd', label: 'Datadog · prod', status: 'idle', activeSessions: 0 }];
  receive({ ...railSnapshot, servers, sessions: [], connections: [connection] });
  const preview = { type: 'connectionPreview', connectionId: 'dd', range: '1h' };
  receive({ ...preview, query: '', statement: 'status:(error)', local: [] });
  app.search.setQuery('level:error', true);
  receive({ ...preview, query: 'level:error', local: [], error: 'That filter cannot be sent.' });
  assert.equal(get('connectionPreview').textContent, 'That filter cannot be sent.');
  get('connectionSyntax').listeners.get('click')!();
  assert.equal(get('connectionNative').value, '');
});
