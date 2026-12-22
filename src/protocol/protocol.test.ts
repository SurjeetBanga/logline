import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseViewRequest } from './messages';

test('message boundary rejects invalid actions and source coordinates', () => {
  for (const value of [
    null,
    [],
    'run',
    { type: 'unknown' },
    { type: 'openSource', id: 1, block: -1, line: 0 },
    { type: 'context', id: '1' },
    { type: 'copy', id: NaN },
    { type: 'exportContext', ids: '1,2' },
    { type: 'aiCall', traceId: 'abc' },
    { type: 'aiCall', traceId: 'abc', spanId: '../x' },
    { type: 'copyAiCall', traceId: 1, spanId: 'b' },
  ]) {
    assert.equal(parseViewRequest(value), undefined);
  }
  assert.deepEqual(parseViewRequest({ type: 'aiCall', traceId: 'abc', spanId: 'def', extra: 1 }), {
    type: 'aiCall',
    traceId: 'abc',
    spanId: 'def',
  });
  assert.deepEqual(parseViewRequest({ type: 'aiCalls', limit: 5 }), { type: 'aiCalls' });
  assert.deepEqual(parseViewRequest({ type: 'doctorAction', action: 'fix', siteId: 'a.ts\u00001', extra: 1 }), {
    type: 'doctorAction',
    action: 'fix',
    siteId: 'a.ts\u00001',
  });
  assert.deepEqual(parseViewRequest({ type: 'doctorAction', action: 'report' }), {
    type: 'doctorAction',
    action: 'report',
  });
  assert.equal(
    (parseViewRequest({ type: 'snapshot', doctorRevision: 4 }) as { doctorRevision?: number }).doctorRevision,
    4,
  );
  assert.equal(
    (parseViewRequest({ type: 'snapshot', doctorRevision: -1 }) as { doctorRevision?: number }).doctorRevision,
    undefined,
  );
  assert.equal(
    parseViewRequest({ type: 'doctorAction', action: 'fix' }),
    undefined,
    'a statement action needs a statement',
  );
  assert.equal(parseViewRequest({ type: 'doctorAction', action: 'delete', siteId: 'a' }), undefined);
  assert.deepEqual(
    parseViewRequest({ type: 'openSource', id: 1, block: 0, line: 2, file: '/tmp/other', command: 'run' }),
    { type: 'openSource', id: 1, block: 0, line: 2 },
  );
  assert.deepEqual(
    parseViewRequest({ type: 'copyFiltered', query: 'status:500', levels: ['error'], serverId: 'api' }),
    { type: 'copyFiltered', query: 'status:500', levels: ['error'], serverId: 'api' },
  );
  assert.deepEqual(parseViewRequest({ type: 'stop', serverId: 'api', sessionId: 'run-1', ignored: true }), {
    type: 'stop',
    serverId: 'api',
    sessionId: 'run-1',
  });
  assert.equal(parseViewRequest({ type: 'stop', sessionId: 42 })?.type, 'stop');
  assert.equal((parseViewRequest({ type: 'stop', sessionId: 42 }) as { sessionId?: string }).sessionId, undefined);
  assert.deepEqual(parseViewRequest({ type: 'showGuide', section: 'whatsNew', ignored: true }), {
    type: 'showGuide',
    section: 'whatsNew',
  });
  assert.deepEqual(parseViewRequest({ type: 'showGuide', section: 'unknown' }), {
    type: 'showGuide',
    section: 'guide',
  });
  assert.deepEqual(parseViewRequest({ type: 'traces', limit: 5 }), { type: 'traces' });
  assert.deepEqual(parseViewRequest({ type: 'traces', operation: 'GET /orders/*' }), {
    type: 'traces',
    operation: 'GET /orders/*',
  });
  assert.deepEqual(parseViewRequest({ type: 'trace', traceId: 'req:7c/1a', by: 'requestId' }), {
    type: 'trace',
    traceId: 'req:7c/1a',
    by: 'requestId',
  });
  assert.deepEqual(
    parseViewRequest({ type: 'trace', traceId: 'req#42 a', by: 'requestId' }),
    { type: 'trace', traceId: 'req#42 a', by: 'requestId' },
    'any id the Requests tab can list',
  );
  assert.equal(parseViewRequest({ type: 'trace', traceId: 'a\nb', by: 'requestId' }), undefined);
  assert.equal(parseViewRequest({ type: 'trace', traceId: 'x'.repeat(257), by: 'requestId' }), undefined);
  assert.equal(parseViewRequest({ type: 'trace', traceId: 'req:7c/1a' }), undefined, 'a trace id is plainer');
  assert.equal(parseViewRequest({ type: 'trace', traceId: '' }), undefined);
  assert.deepEqual(parseViewRequest({ type: 'breakOnEvent', id: 7 }), { type: 'breakOnEvent', id: 7 });
  assert.equal(parseViewRequest({ type: 'breakOnEvent', id: -1 }), undefined);
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        parseViewRequest({ type: 'breakOnQuery', query: 'level:error', levels: ['error', 3], serverId: 'api' }),
      ),
    ),
    { type: 'breakOnQuery', query: 'level:error', levels: ['error'] },
  );
});

test('message boundary preserves an empty level selection and normalizes pagination', () => {
  const request = parseViewRequest({
    type: 'snapshot',
    levels: [],
    page: -3,
    before: Infinity,
    columns: ['service', null],
    sortDirection: 'other',
    query: 42,
  });
  assert.ok(request?.type === 'snapshot');
  assert.deepEqual(request.levels, []);
  assert.deepEqual(request.columns, ['service']);
  assert.equal(request.page, undefined);
  assert.equal(request.before, undefined);
  assert.equal(request.query, undefined);
  assert.equal(request.sortDirection, 'asc');
  const requestWithId = parseViewRequest({ type: 'snapshot', requestId: 9 });
  assert.equal(requestWithId?.type === 'snapshot' ? requestWithId.requestId : undefined, 9);
  assert.deepEqual(parseViewRequest({ type: 'exportContext', ids: [1, '2', -3, 4.5, 5] }), {
    type: 'exportContext',
    ids: [1, 5],
  });
});

test('connection requests need a connection id, and bound their query and range', () => {
  for (const value of [
    { type: 'connectionFetch', query: 'level:error', range: '1h' },
    { type: 'connectionPreview', connectionId: '', query: '' },
    { type: 'connectionTail', connectionId: 7 },
    { type: 'connectionSql' },
  ])
    assert.equal(parseViewRequest(value), undefined, JSON.stringify(value));
  assert.deepEqual(
    parseViewRequest({ type: 'connectionFetch', connectionId: 'app', query: 'level:error', range: '24h' }),
    {
      type: 'connectionFetch',
      connectionId: 'app',
      query: 'level:error',
      range: '24h',
    },
  );
  // An unknown range falls back to the last hour; a long query is cut to the search limit.
  assert.deepEqual(
    parseViewRequest({ type: 'connectionPreview', connectionId: 'app', query: 'x'.repeat(2000), range: 'constructor' }),
    { type: 'connectionPreview', connectionId: 'app', query: 'x'.repeat(1024), range: '1h' },
  );
  assert.deepEqual(parseViewRequest({ type: 'connectionTail', connectionId: 'app', enabled: 'yes' }), {
    type: 'connectionTail',
    connectionId: 'app',
    query: '',
    enabled: false,
  });
  assert.deepEqual(parseViewRequest({ type: 'connectionSql', connectionId: 'app', query: 'ignored' }), {
    type: 'connectionSql',
    connectionId: 'app',
  });
  assert.deepEqual(parseViewRequest({ type: 'addConnection', extra: true }), { type: 'addConnection' });
  assert.deepEqual(parseViewRequest({ type: 'addConnection', category: 'database' }), {
    type: 'addConnection',
    category: 'database',
  });
  assert.deepEqual(parseViewRequest({ type: 'addConnection', category: 'x' }), { type: 'addConnection' });
});

test('compare requests name a production source and a local source', () => {
  assert.equal(parseViewRequest({ type: 'compare', baselineServerId: 'conn:prod' }), undefined);
  assert.equal(parseViewRequest({ type: 'compare', localServerId: 'npm' }), undefined);
  assert.deepEqual(
    parseViewRequest({
      type: 'compare',
      baselineServerId: 'conn:prod',
      baselineSessionId: 'p1',
      localServerId: 'npm',
      x: 1,
    }),
    { type: 'compare', baselineServerId: 'conn:prod', localServerId: 'npm', baselineSessionId: 'p1' },
  );
  assert.deepEqual(
    parseViewRequest({ type: 'compare', baselineServerId: 'prod.log', localServerId: 'npm', baselineSessionId: 5 }),
    {
      type: 'compare',
      baselineServerId: 'prod.log',
      localServerId: 'npm',
    },
  );
});

test('a Datadog link request names its connection', () => {
  assert.deepEqual(parseViewRequest({ type: 'connectionLink', connectionId: 'prod', url: 'ignored' }), {
    type: 'connectionLink',
    connectionId: 'prod',
  });
  assert.equal(parseViewRequest({ type: 'connectionLink' }), undefined);
});

test('metric requests need a connection and a query; a fetch can name an exact window', () => {
  assert.deepEqual(parseViewRequest({ type: 'metricQuery', connectionId: 'prod', query: 'avg:x{*}', range: '4h' }), {
    type: 'metricQuery',
    connectionId: 'prod',
    query: 'avg:x{*}',
    range: '4h',
  });
  assert.equal(parseViewRequest({ type: 'metricQuery', connectionId: 'prod', query: '  ' }), undefined);
  assert.equal(parseViewRequest({ type: 'metricWatch', query: 'x' }), undefined);
  assert.deepEqual(parseViewRequest({ type: 'metricWatch', connectionId: 'prod', query: 'x', enabled: true }), {
    type: 'metricWatch',
    connectionId: 'prod',
    query: 'x',
    enabled: true,
  });
  assert.deepEqual(parseViewRequest({ type: 'metricNames', connectionId: 'prod', search: 'trace' }), {
    type: 'metricNames',
    connectionId: 'prod',
    search: 'trace',
  });
  assert.deepEqual(
    parseViewRequest({ type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h', fromMs: 10, toMs: 20 }),
    { type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h', fromMs: 10, toMs: 20 },
  );
  // A window that ends before it starts is ignored.
  assert.deepEqual(
    parseViewRequest({ type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h', fromMs: 20, toMs: 10 }),
    { type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h' },
  );
  // A query in Datadog's syntax goes with fetches and tails, never with an empty one or a preview.
  assert.deepEqual(
    parseViewRequest({ type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h', native: 'service:a' }),
    { type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h', native: 'service:a' },
  );
  assert.deepEqual(
    parseViewRequest({ type: 'connectionTail', connectionId: 'prod', query: '', enabled: true, native: '@x:>1' }),
    { type: 'connectionTail', connectionId: 'prod', query: '', enabled: true, native: '@x:>1' },
  );
  assert.deepEqual(
    parseViewRequest({ type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h', native: '  ' }),
    { type: 'connectionFetch', connectionId: 'prod', query: '', range: '1h' },
  );
  assert.deepEqual(
    parseViewRequest({ type: 'connectionPreview', connectionId: 'prod', query: '', range: '1h', native: 'x' }),
    { type: 'connectionPreview', connectionId: 'prod', query: '', range: '1h' },
  );
  assert.deepEqual(parseViewRequest({ type: 'connectionServices', connectionId: 'prod', range: 'nope' }), {
    type: 'connectionServices',
    connectionId: 'prod',
    range: '1h',
  });
  assert.equal(parseViewRequest({ type: 'connectionServices' }), undefined);
});

test('an agent permission request names its connection and whether to allow', () => {
  assert.deepEqual(parseViewRequest({ type: 'connectionAgents', connectionId: 'prod', enabled: true }), {
    type: 'connectionAgents',
    connectionId: 'prod',
    enabled: true,
  });
  assert.deepEqual(parseViewRequest({ type: 'connectionAgents', connectionId: 'prod', enabled: 'yes' }), {
    type: 'connectionAgents',
    connectionId: 'prod',
    enabled: false,
  });
  assert.equal(parseViewRequest({ type: 'connectionAgents' }), undefined);
});

test('Connect names only a known agent, and Settings opens only a Logline setting', () => {
  assert.deepEqual(parseViewRequest({ type: 'connectAgent', agent: 'codex' }), {
    type: 'connectAgent',
    agent: 'codex',
  });
  assert.deepEqual(parseViewRequest({ type: 'connectAgent', agent: 'other' }), { type: 'connectAgent' });
  assert.deepEqual(parseViewRequest({ type: 'config', setting: 'logline.maxMemoryMb' }), {
    type: 'config',
    setting: 'logline.maxMemoryMb',
  });
  for (const setting of ['editor.fontSize', 'logline.', 'logline.x; rm', 42])
    assert.deepEqual(parseViewRequest({ type: 'config', setting }), { type: 'config' });
  for (const action of ['capture', 'openFile', 'connection', 'agent', 'runCommand', 'shellDocs'])
    assert.deepEqual(parseViewRequest({ type: 'emptyAction', action }), { type: 'emptyAction', action });
  assert.equal(parseViewRequest({ type: 'emptyAction', action: 'rm' }), undefined);
  assert.deepEqual(parseViewRequest({ type: 'openBrowser', url: 'ignored' }), { type: 'openBrowser' });
  assert.deepEqual(parseViewRequest({ type: 'followFile', path: 'ignored' }), { type: 'followFile' });
  assert.deepEqual(parseViewRequest({ type: 'followSystemLog', log: 'ignored' }), { type: 'followSystemLog' });
});

test('removing a source names it, and removing a connection names the connection', () => {
  assert.deepEqual(parseViewRequest({ type: 'removeSource', serverId: 'api' }), {
    type: 'removeSource',
    serverId: 'api',
  });
  assert.equal(parseViewRequest({ type: 'removeSource' }), undefined);
  assert.deepEqual(parseViewRequest({ type: 'removeRun', sessionId: 'run-1' }), {
    type: 'removeRun',
    sessionId: 'run-1',
  });
  assert.equal(parseViewRequest({ type: 'removeRun' }), undefined);
  assert.deepEqual(parseViewRequest({ type: 'removeFinishedRuns', serverId: 'conn:dd' }), {
    type: 'removeFinishedRuns',
    serverId: 'conn:dd',
  });
  assert.deepEqual(parseViewRequest({ type: 'reloadAgentSessions', sessionId: 'run-1', serverId: 7 }), {
    type: 'reloadAgentSessions',
    sessionId: 'run-1',
  });
  assert.deepEqual(parseViewRequest({ type: 'reloadAgentSessions' }), { type: 'reloadAgentSessions' });
  assert.deepEqual(parseViewRequest({ type: 'removeConnection', connectionId: 'prod' }), {
    type: 'removeConnection',
    connectionId: 'prod',
  });
  assert.equal(parseViewRequest({ type: 'removeConnection' }), undefined);
});

test('the welcome reports it was seen', () => {
  assert.deepEqual(parseViewRequest({ type: 'onboardingSeen' }), { type: 'onboardingSeen' });
});

test('the welcome choice and panel width are read only when they are valid', () => {
  assert.deepEqual(parseViewRequest({ type: 'onboardingSeen', choice: 'run' }), {
    type: 'onboardingSeen',
    choice: 'run',
  });
  assert.deepEqual(parseViewRequest({ type: 'onboardingSeen', offer: 'dismissed' }), {
    type: 'onboardingSeen',
    offer: 'dismissed',
  });
  assert.deepEqual(parseViewRequest({ type: 'onboardingSeen', choice: 'tour', offer: 'run' }), {
    type: 'onboardingSeen',
  });
  assert.deepEqual(parseViewRequest({ type: 'onboardingSeen', choice: 'my secret' }), { type: 'onboardingSeen' });
  assert.deepEqual(parseViewRequest({ type: 'panelSize', width: 640 }), { type: 'panelSize', width: 640 });
  for (const width of [0, -1, Number.NaN, '640'])
    assert.equal(parseViewRequest({ type: 'panelSize', width }), undefined);
});

test('a panel failure keeps only a known error type, a flag, and positions in range', () => {
  assert.deepEqual(
    parseViewRequest({ type: 'panelError', kind: 'TypeError', rejected: false, line: 2, column: 4518 }),
    {
      type: 'panelError',
      kind: 'TypeError',
      rejected: false,
      line: 2,
      column: 4518,
    },
  );
  assert.deepEqual(
    parseViewRequest({
      type: 'panelError',
      kind: 'card declined for jane',
      rejected: 'yes',
      line: 1.5,
      column: 123456789012,
      message: 'boom',
    }),
    { type: 'panelError' },
  );
});

test('About dialog actions are a known button, and carry nothing else', () => {
  assert.deepEqual(parseViewRequest({ type: 'aboutAction', action: 'github' }), {
    type: 'aboutAction',
    action: 'github',
  });
  assert.equal(parseViewRequest({ type: 'aboutAction', action: 'rm -rf' }), undefined);
  assert.equal(parseViewRequest({ type: 'aboutAction', action: 'sponsor' }), undefined, 'a button since removed');
  assert.deepEqual(
    parseViewRequest({ type: 'aboutAction', action: 'copy', info: { version: '1.20.0', editor: 'x', system: 'y' } }),
    { type: 'aboutAction', action: 'copy' },
  );
});

test('span requests need a trace and a span id, and a copy asks for the whole span only with one', () => {
  for (const value of [
    { type: 'span', traceId: 'abc' },
    { type: 'span', traceId: 'abc', spanId: '../x' },
    { type: 'span', traceId: 1, spanId: 'b' },
    { type: 'copySpan' },
    { type: 'copySpan', traceId: '../x' },
    { type: 'copySpan', traceId: 'abc', spanId: 'a b' },
    { type: 'copySpan', traceId: 'abc', spanId: 'x'.repeat(129) },
  ])
    assert.equal(parseViewRequest(value), undefined, JSON.stringify(value));
  assert.deepEqual(parseViewRequest({ type: 'span', traceId: 'abc', spanId: 'def', extra: 1 }), {
    type: 'span',
    traceId: 'abc',
    spanId: 'def',
  });
  assert.deepEqual(parseViewRequest({ type: 'copySpan', traceId: 'abc' }), { type: 'copySpan', traceId: 'abc' });
  assert.deepEqual(parseViewRequest({ type: 'copySpan', traceId: 'abc', whole: true }), {
    type: 'copySpan',
    traceId: 'abc',
  });
  assert.deepEqual(parseViewRequest({ type: 'copySpan', traceId: 'abc', spanId: 'def' }), {
    type: 'copySpan',
    traceId: 'abc',
    spanId: 'def',
  });
  assert.deepEqual(parseViewRequest({ type: 'copySpan', traceId: 'abc', spanId: 'def', whole: true }), {
    type: 'copySpan',
    traceId: 'abc',
    spanId: 'def',
    whole: true,
  });
});

test('an analysis request carries its request id only when it is a count', () => {
  const requestId = (value: unknown) =>
    (parseViewRequest({ type: 'analysis', requestId: value }) as { requestId?: number }).requestId;
  assert.equal(requestId(3), 3);
  assert.equal(requestId(-1), undefined);
  assert.equal(requestId('3'), undefined);
});

test('an analysis request asks for more rows only as counts, each held to its cap', () => {
  const more = (value: unknown) => (parseViewRequest({ type: 'analysis', more: value }) as { more?: unknown }).more;
  assert.deepEqual(more({ patterns: 40, errorGroups: 40, values: 10 }), { patterns: 40, errorGroups: 40, values: 10 });
  assert.deepEqual(more({ patterns: 5000, errorGroups: 5000, values: 5000 }), {
    patterns: 200,
    errorGroups: 100,
    values: 50,
  });
  assert.deepEqual(more({ patterns: -1, errorGroups: 1.5, values: '10', other: 3 }), undefined);
  assert.equal(more('patterns'), undefined);
  assert.equal(more(undefined), undefined);
});

test('an analysis request contrasts a window only when its ends are finite and in order', () => {
  const focus = (value: unknown) => (parseViewRequest({ type: 'analysis', focus: value }) as { focus?: unknown }).focus;
  assert.deepEqual(focus({ from: 1000, to: 2000, other: 3 }), { from: 1000, to: 2000 });
  assert.equal(focus({ from: 2000, to: 1000 }), undefined);
  assert.equal(focus({ from: 1000, to: 1000 }), undefined);
  assert.equal(focus({ from: 1000, to: Infinity }), undefined);
  assert.equal(focus({ from: '1000', to: 2000 }), undefined);
  assert.equal(focus({ from: Number.NaN, to: 2000 }), undefined);
  assert.equal(focus([1000, 2000]), undefined);
  assert.equal(focus(undefined), undefined);
});

test('an analysis request charts at most six series, each with a short id and the field its measure needs', () => {
  const series = (value: unknown) =>
    (parseViewRequest({ type: 'analysis', series: value }) as { series?: unknown }).series;
  assert.deepEqual(
    series([
      { id: 'a', query: 'cache miss', measure: 'count', extra: 1 },
      { id: 'b', field: 'queue.depth', measure: 'max' },
      { id: 'c', query: 'path:/a', field: 'durationMs', measure: 'p95' },
    ]),
    [
      { id: 'a', query: 'cache miss', measure: 'count' },
      { id: 'b', field: 'queue.depth', measure: 'max' },
      { id: 'c', query: 'path:/a', field: 'durationMs', measure: 'p95' },
    ],
  );
  // A count keeps no field; avg, p95, and max need one with a field's name.
  assert.deepEqual(series([{ id: 'a', field: 'ms', measure: 'count' }]), [{ id: 'a', measure: 'count' }]);
  assert.equal(series([{ id: 'a', measure: 'avg' }]), undefined);
  assert.equal(series([{ id: 'a', field: 'x y', measure: 'avg' }]), undefined);
  assert.equal(series([{ id: 'x'.repeat(41), measure: 'count' }]), undefined);
  assert.equal(series([{ id: 'a', query: 'q'.repeat(501), measure: 'count' }]), undefined);
  assert.equal(series([{ id: 'a', measure: 'median' }]), undefined);
  assert.equal((series(Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, measure: 'count' }))) as []).length, 6);
  assert.equal(series({ id: 'a', measure: 'count' }), undefined);
  assert.equal(series(undefined), undefined);
});

test('investigate messages keep a short search and need an event id', () => {
  assert.deepEqual(parseViewRequest({ type: 'investigate', id: 3 }), { type: 'investigate', id: 3 });
  // Where it was started is kept only as one of its two names.
  assert.deepEqual(parseViewRequest({ type: 'investigate', id: 3, from: 'analyze' }), {
    type: 'investigate',
    id: 3,
    from: 'analyze',
  });
  assert.deepEqual(parseViewRequest({ type: 'investigate', id: 3, from: 'somewhere' }), { type: 'investigate', id: 3 });
  assert.deepEqual(parseViewRequest({ type: 'investigate', id: 3, query: 'message:"boom"', ignored: true }), {
    type: 'investigate',
    id: 3,
    query: 'message:"boom"',
  });
  assert.deepEqual(parseViewRequest({ type: 'investigate', id: 3, query: 'x'.repeat(2001) }), {
    type: 'investigate',
    id: 3,
  });
  assert.equal(parseViewRequest({ type: 'investigate' }), undefined);
  assert.equal(parseViewRequest({ type: 'investigate', id: '3' }), undefined);
  assert.equal(parseViewRequest({ type: 'investigate', id: -1 }), undefined);
});

test('agentCall messages need an event id and one of three actions', () => {
  for (const action of ['logs', 'transcript', 'terminal'])
    assert.deepEqual(parseViewRequest({ type: 'agentCall', id: 4, action, ignored: 1 }), {
      type: 'agentCall',
      id: 4,
      action,
    });
  assert.equal(parseViewRequest({ type: 'agentCall', id: 4, action: 'run' }), undefined);
  assert.equal(parseViewRequest({ type: 'agentCall', id: 4 }), undefined);
  assert.equal(parseViewRequest({ type: 'agentCall', action: 'logs' }), undefined);
  assert.equal(parseViewRequest({ type: 'agentCall', id: -1, action: 'logs' }), undefined);
});

test('a watchSavedSearch request needs an id, and watches only when told to', () => {
  assert.deepEqual(parseViewRequest({ type: 'watchSavedSearch', id: 'a', watch: true }), {
    type: 'watchSavedSearch',
    id: 'a',
    watch: true,
  });
  assert.deepEqual(parseViewRequest({ type: 'watchSavedSearch', id: 'a', watch: 'yes' }), {
    type: 'watchSavedSearch',
    id: 'a',
    watch: false,
  });
  assert.equal(parseViewRequest({ type: 'watchSavedSearch', watch: true }), undefined);
  assert.equal(parseViewRequest({ type: 'watchSavedSearch', id: 5, watch: true }), undefined);
});

test('a snapshot request carries value highlight rules, bounded, and drops malformed ones', () => {
  const request = parseViewRequest({
    type: 'snapshot',
    highlights: [{ field: 'requestId', value: 'v'.repeat(300) }, { field: 1, value: 'x' }, null, 'q'],
  }) as { highlights?: unknown[] };
  assert.deepEqual(request.highlights, [{ field: 'requestId', value: 'v'.repeat(256) }, 'q']);
});

test('a snapshot request carries at most eight highlight queries of at most 256 characters', () => {
  const request = parseViewRequest({
    type: 'snapshot',
    highlights: [...Array.from({ length: 10 }, (_, index) => `q${index}`).slice(0, 7), 'x'.repeat(300), 'extra'],
  });
  assert.ok(request?.type === 'snapshot');
  assert.equal(request.highlights?.length, 8);
  assert.equal((request.highlights![7] as string).length, 256);
  assert.equal(
    (parseViewRequest({ type: 'snapshot', highlights: 'a' }) as { highlights?: unknown }).highlights,
    undefined,
  );
});

test('a summary request keeps its filters, and bounds the groups it asks for', () => {
  assert.deepEqual(
    parseViewRequest({
      type: 'aggregate',
      query: 'level:error | count by route',
      serverId: 'api',
      sessionId: 'run',
      levels: ['error', 5],
      from: 1,
      to: Infinity,
      requestId: 3,
      limit: 10_000,
      extra: true,
    }),
    {
      type: 'aggregate',
      query: 'level:error | count by route',
      serverId: 'api',
      sessionId: 'run',
      levels: ['error'],
      from: 1,
      to: undefined,
      requestId: 3,
      limit: 200,
    },
  );
  for (const limit of [0, -1, 1.5, '20', null])
    assert.ok(!('limit' in parseViewRequest({ type: 'aggregate', query: 5, limit })!), String(limit));
});
