import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentAccessError, AgentLogAccess } from './agent-access';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const { boundedText } = withVscode(
  fakeVscode({ lm: {} }).vscode,
  () => require('./agent-tools') as typeof import('./agent-tools'),
);
import { LogStore } from '../../core/log-store';
import { SessionRegistry } from '../../capture/session-registry';

function fixture() {
  const store = new LogStore();
  store.add({
    id: 1,
    serverId: 'api',
    server: 'API',
    sessionId: 'a',
    level: 'error',
    message: 'token: secret',
    raw: '{"level":"error","token":"secret"}',
  });
  store.add({
    id: 2,
    serverId: 'web',
    server: 'Web',
    sessionId: 'w',
    level: 'info',
    message: 'private',
    raw: '{"message":"private"}',
  });
  return { store, access: new AgentLogAccess(store, new SessionRegistry(), () => 2) };
}

test('agent access requires an explicit source grant and redacts results', () => {
  const { access } = fixture();
  assert.throws(
    () => access.list(),
    (error: unknown) => error instanceof AgentAccessError && error.code === 'NOT_SHARED',
  );
  const share = access.share(['api']);
  const result = access.search({ shareId: share.shareId!, query: '' });
  assert.equal(result.events.length, 1);
  assert.doesNotMatch(result.events[0].raw!, /secret/);
  assert.throws(
    () => access.search({ shareId: share.shareId!, sourceIds: ['web'] }),
    (error: unknown) => error instanceof AgentAccessError && error.code === 'NOT_SHARED',
  );
});

test('agent chats discover shared runs without a handoff and lose access after sharing stops', () => {
  const { access } = fixture();
  access.share(['api']);
  const discovered = access.list();
  assert.equal(discovered.active, true);
  assert.deepEqual(
    discovered.sources.map((source) => source.id),
    ['api'],
  );
  assert.equal(access.search({ shareId: discovered.shareId! }).events.length, 1);
  access.revoke();
  assert.throws(
    () => access.list(),
    (error: unknown) => error instanceof AgentAccessError && error.code === 'NOT_SHARED',
  );
  assert.throws(
    () => access.search({ shareId: discovered.shareId! }),
    (error: unknown) => error instanceof AgentAccessError && error.code === 'NOT_SHARED',
  );
});

test('agent cursors are bound to the active share revision', () => {
  const { access } = fixture();
  const first = access.share(['api']);
  const result = access.search({ shareId: first.shareId!, limit: 1 });
  access.share(['api']);
  assert.throws(
    () => access.search({ shareId: first.shareId!, cursor: result.nextCursor }),
    (error: unknown) => error instanceof AgentAccessError && error.code === 'SHARE_CHANGED',
  );
});

test('agent cursors are bound to their search filters', () => {
  const { access } = fixture();
  const share = access.share(['api']);
  const result = access.search({ shareId: share.shareId!, limit: 1 });
  assert.equal(result.nextCursor, undefined);
  // A multi-event source produces a continuation cursor with the same grant.
  const store = new LogStore();
  store.add({ id: 1, serverId: 'api', level: 'info', message: 'one' });
  store.add({ id: 2, serverId: 'api', level: 'info', message: 'two' });
  const access2 = new AgentLogAccess(store, new SessionRegistry(), () => 2);
  const share2 = access2.share(['api']);
  const page = access2.search({ shareId: share2.shareId!, limit: 1 });
  assert.ok(page.nextCursor);
  assert.throws(
    () => access2.search({ shareId: share2.shareId!, query: 'two', cursor: page.nextCursor }),
    (error: unknown) => error instanceof AgentAccessError && error.code === 'SHARE_CHANGED',
  );
});

test('agent grants are scoped to selected runs and exclude later runs', () => {
  const store = new LogStore();
  store.add({ id: 1, serverId: 'api', sessionId: 'run-a', level: 'error', message: 'first' });
  store.add({ id: 2, serverId: 'api', sessionId: 'run-b', level: 'error', message: 'later' });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 2);
  const share = access.share(['api'], undefined, ['run-a']);
  assert.deepEqual(
    access.search({ shareId: share.shareId!, limit: 10 }).events.map((event) => event.message),
    ['first'],
  );
  assert.throws(
    () => access.inspect(share.shareId!, 2),
    (error: unknown) => error instanceof AgentAccessError && error.code === 'EVENT_UNAVAILABLE',
  );
});

test('runs added to a share of chosen runs keep its id, and a share of everything reads every run', () => {
  const store = new LogStore();
  store.add({ id: 1, serverId: 'api', sessionId: 'run-a', level: 'error', message: 'first' });
  store.add({ id: 2, serverId: 'api', sessionId: 'run-b', level: 'error', message: 'later' });
  store.add({ id: 3, serverId: 'api', level: 'info', message: 'outside any run' });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 3);
  assert.equal(access.sharesRun('api', 'run-a'), false, 'nothing shared');
  const share = access.share(['api'], undefined, ['run-a']);
  assert.equal(access.sharesRun('api', 'run-b'), false);
  access.addRuns([
    { sourceId: 'api', sessionId: 'run-b' },
    { sourceId: 'api', sessionId: '*' },
  ]);
  assert.equal(access.sharesRun('api', 'run-b'), true);
  assert.equal(access.status().shareId, share.shareId, 'an agent reading the share goes on reading it');
  assert.deepEqual(
    access.search({ shareId: share.shareId!, limit: 10 }).events.map((event) => event.id),
    [3, 2, 1],
  );
  access.shareAll();
  assert.equal(access.sharesRun('api', '*'), true);
  access.revoke();
  assert.equal(access.sharesRun('api', 'run-a'), false);
});

test('agent search stays bounded for large retained stores and returns a cursor', () => {
  const store = new LogStore(200_000, 200 * 1024 * 1024);
  for (let id = 1; id <= 150_000; id++)
    store.add({ id, serverId: 'api', sessionId: 'run', level: 'info', message: 'line' });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 150_000);
  const share = access.share(['api']);
  const result = access.search({ shareId: share.shareId!, limit: 1 });
  assert.equal(result.matched, 150_000);
  assert.equal(result.events.length, 1);
  assert.ok(result.nextCursor);
});

test('agent pagination merges sources newest-first with opaque per-source cursors', () => {
  const store = new LogStore();
  for (const [id, source] of [
    [1, 'api'],
    [2, 'web'],
    [3, 'api'],
    [4, 'web'],
    [5, 'api'],
    [6, 'web'],
  ] as const)
    store.add({ id, serverId: source, sessionId: source, level: 'info', message: String(id) });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 6);
  const share = access.shareAll();
  const first = access.search({ shareId: share.shareId!, limit: 2 });
  const second = access.search({ shareId: share.shareId!, limit: 2, cursor: first.nextCursor });
  const third = access.search({ shareId: share.shareId!, limit: 2, cursor: second.nextCursor });
  assert.deepEqual(
    first.events.map((event) => event.id),
    [6, 5],
  );
  assert.deepEqual(
    second.events.map((event) => event.id),
    [4, 3],
  );
  assert.deepEqual(
    third.events.map((event) => event.id),
    [2, 1],
  );
  assert.equal(first.matched, 6);
  assert.equal(third.hasMore, false);
});

test('agent session filters use indexed counts and analyze only the newest 10,000 matches', () => {
  const store = new LogStore(20_000, 100 * 1024 * 1024);
  for (let id = 1; id <= 12_000; id++) {
    store.add({
      id,
      serverId: id % 2 ? 'api' : 'web',
      sessionId: id % 3 ? 'run-a' : 'run-b',
      level: 'info',
      message: `event ${id}`,
    });
  }
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 12_000);
  const share = access.shareAll();
  const filtered = access.search({ shareId: share.shareId!, sessionIds: ['run-b'], limit: 200 });
  assert.ok(filtered.events.every((event) => event.sessionId === 'run-b'));
  assert.equal(filtered.matched, 4_000);
  const analysis = access.analyze({ shareId: share.shareId! }) as {
    coverage: { matched: number; analyzed: number; limited: boolean };
  };
  assert.deepEqual(analysis.coverage, { matched: 12_000, analyzed: 10_000, limited: true });
});

test('agent redaction applies configured fields to metadata and payloads', () => {
  const store = new LogStore();
  store.add({
    id: 1,
    serverId: 'api',
    sessionId: 'run',
    server: 'customer=acme-secret',
    level: 'info',
    message: 'customer=acme-secret',
    raw: '{"customer":"acme-secret"}',
  });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 1, { fields: ['customer'] });
  const share = access.share(['api']);
  const result = access.search({ shareId: share.shareId! });
  assert.doesNotMatch(result.events[0].server ?? '', /acme-secret/);
  assert.doesNotMatch(result.events[0].message ?? '', /acme-secret/);
  assert.doesNotMatch(result.events[0].raw ?? '', /acme-secret/);
});

test('all sharing discovers new runs and sources without changing the grant', () => {
  const store = new LogStore();
  let newest = 0;
  const access = new AgentLogAccess(store, new SessionRegistry(), () => newest);
  const share = access.shareAll();
  assert.equal(share.active, true);
  assert.deepEqual(access.search({ shareId: share.shareId! }).events, []);
  for (const [source, run] of [
    ['api', 'a'],
    ['api', 'b'],
    ['web', 'w'],
  ]) {
    store.add({ id: ++newest, serverId: source, sessionId: run, level: 'error', message: 'token: secret' });
  }
  const status = access.list();
  assert.equal(status.shareId, share.shareId);
  assert.equal(status.revision, share.revision);
  assert.deepEqual(status.sources.flatMap((source) => source.runs.map((run) => run.id)).sort(), ['a', 'b', 'w']);
  const result = access.search({ shareId: share.shareId! });
  assert.deepEqual(
    result.events.map((event) => event.id),
    [3, 2, 1],
  );
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.doesNotMatch(JSON.stringify(access.inspect(share.shareId!, 3)), /secret/);
  const analysis = access.analyze({ shareId: share.shareId! }) as { coverage: { matched: number } };
  assert.equal(analysis.coverage.matched, 3);
  access.revoke();
  store.add({ id: ++newest, serverId: 'web', sessionId: 'next', level: 'info' });
  assert.equal(access.isSharedSource('web'), false);
  assert.throws(() => access.inspect(share.shareId!, 3), AgentAccessError);
});

test('all sharing waits for a newly captured source and preserves pagination as sources arrive', async () => {
  const store = new LogStore();
  let newest = 0;
  const access = new AgentLogAccess(store, new SessionRegistry(), () => newest);
  const shareId = access.shareAll().shareId!;
  const waiting = access.wait({ shareId }, 0, 1000);
  store.add({ id: ++newest, serverId: 'api', sessionId: 'a', level: 'info' });
  assert.deepEqual(
    (await waiting).events.map((event) => event.id),
    [1],
  );
  store.add({ id: ++newest, serverId: 'api', sessionId: 'a', level: 'info' });
  const page = access.search({ shareId, limit: 1 });
  assert.ok(page.nextCursor);
  store.add({ id: ++newest, serverId: 'web', sessionId: 'w', level: 'info' });
  assert.deepEqual(
    access.search({ shareId, cursor: page.nextCursor }).events.map((event) => event.id),
    [1],
  );
});

test('agent waits preserve byte truncation metadata', async () => {
  const store = new LogStore(20, 20 * 1024 * 1024);
  for (let id = 1; id <= 10; id++)
    store.add({ id, serverId: 'api', sessionId: 'run', level: 'info', raw: 'x'.repeat(20_000) });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 10);
  const shareId = access.shareAll().shareId!;
  const result = await access.wait({ shareId }, 0, 100);
  assert.ok(result.events.length < 10);
  assert.equal(result.partial, true);
  assert.equal(result.hasMore, true);
});

test('narrowing all sharing to a run excludes later runs and cannot be bypassed with sessionId', () => {
  const store = new LogStore();
  store.add({ id: 1, serverId: 'api', sessionId: 'a', level: 'info' });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 3);
  const all = access.shareAll();
  const selected = access.share(['api'], undefined, ['a']);
  store.add({ id: 2, serverId: 'api', sessionId: 'b', level: 'info' });
  store.add({ id: 3, serverId: 'web', sessionId: 'w', level: 'info' });
  assert.throws(() => access.search({ shareId: all.shareId! }), AgentAccessError);
  assert.deepEqual(
    access.search({ shareId: selected.shareId! }).events.map((event) => event.id),
    [1],
  );
  assert.deepEqual(access.search({ shareId: selected.shareId!, sessionId: 'b' }).events, []);
  assert.throws(() => access.inspect(selected.shareId!, 2), AgentAccessError);
});

test('sharing legacy events without a session does not grant future named runs', () => {
  const store = new LogStore();
  store.add({ id: 1, serverId: 'api', level: 'info' });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 2);
  const shareId = access.share(['api']).shareId!;
  store.add({ id: 2, serverId: 'api', sessionId: 'new', level: 'info' });
  assert.deepEqual(
    access.search({ shareId }).events.map((event) => event.id),
    [1],
  );
  const analysis = access.analyze({ shareId }) as { coverage: { matched: number } };
  assert.equal(analysis.coverage.matched, 1);
});

test('inspecting a JSON error includes the crash that followed it, redacted on its own', () => {
  const store = new LogStore();
  store.add({
    id: 1,
    serverId: 'api',
    server: 'API',
    sessionId: 'a',
    level: 'error',
    message: 'checkout failed',
    raw: '{"level":"error","msg":"checkout failed"}',
    isJson: true,
  });
  const crash = 'TypeError: password=hunter2\n    at f (/srv/a.js:3:7)';
  store.add({
    id: 2,
    serverId: 'api',
    server: 'API',
    sessionId: 'a',
    level: 'error',
    message: 'TypeError: password=hunter2',
    raw: crash,
    attachedTo: 1,
  });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 2);
  const share = access.share(['api']);
  const result = access.inspect(share.shareId!, 1);
  assert.equal(result.crash?.id, 2);
  assert.equal(result.crash?.exceptions?.[0].lines[1].source?.file, '/srv/a.js');
  assert.doesNotMatch(JSON.stringify(result), /hunter2/);
  assert.equal(access.inspect(share.shareId!, 2).event.attachedTo, 1);
});

test('an attached crash never pushes an inspect result past the tool limit', () => {
  const store = new LogStore();
  const run = { serverId: 'api', server: 'API', sessionId: 'a' };
  // Surrounding events already fill most of the budget.
  const filler = 'x'.repeat(3000);
  for (let id = 1; id <= 12; id++) store.add({ id, ...run, level: 'info', message: filler, raw: filler });
  store.add({
    id: 13,
    ...run,
    level: 'error',
    message: 'checkout failed',
    raw: '{"level":"error","msg":"checkout failed"}',
    isJson: true,
  });
  const frames = Array.from({ length: 200 }, (_, i) => `    at f${i} (/srv/app/module${i}.js:${i + 1}:1)`).join('\n');
  store.add({
    id: 14,
    ...run,
    level: 'error',
    message: 'TypeError: x',
    raw: `TypeError: x\n${frames}`,
    attachedTo: 13,
  });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 14);
  const share = access.share(['api']);
  const result = access.inspect(share.shareId!, 13);
  assert.deepEqual(result.crash, { id: 14, message: 'TypeError: x' }, 'only the summary fits');
  assert.doesNotMatch(boundedText(result), /RESULT_TOO_LARGE/);
  // With the crash's frames it would have been over the inspect budget.
  const full = { ...result, crash: { ...result.crash, exceptions: access.inspect(share.shareId!, 14).exceptions } };
  assert.ok(Buffer.byteLength(JSON.stringify(full), 'utf8') > 56 * 1024);
});

test('inspecting an event among wide structured logs stays within the tool limit', () => {
  const store = new LogStore();
  const run = { serverId: 'api', server: 'API', sessionId: 'a' };
  const fields: Record<string, string> = {};
  for (let i = 0; i < 80; i++) fields[`req.header${i}`] = `value-${'x'.repeat(20)}${i}`;
  for (let id = 1; id <= 60; id++)
    store.add({
      id,
      ...run,
      level: 'info',
      message: `request ${id}`,
      raw: JSON.stringify(fields),
      isJson: true,
      fields,
    });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 60);
  const share = access.share(['api']);
  const result = access.inspect(share.shareId!, 30);
  assert.doesNotMatch(boundedText(result), /RESULT_TOO_LARGE/);
  assert.equal(result.limited, true);
  assert.equal(result.event.fields?.['req.header0'], fields['req.header0'], 'the inspected event keeps its fields');
  assert.ok(
    result.context.some((event) => event.id === 29) && result.context.some((event) => event.id === 31),
    'the nearest neighbours are kept',
  );
  assert.ok(
    result.context.every((event) => event.fields === undefined),
    'neighbours are sent as summaries',
  );
});

test('an inspect result that fits is sent whole', () => {
  const { access } = fixture();
  const share = access.share(['api']);
  const result = access.inspect(share.shareId!, 1);
  assert.equal(result.limited, undefined);
});

test('several agents can wait at once, up to a bound', async () => {
  const store = new LogStore();
  let newest = 0;
  const access = new AgentLogAccess(store, new SessionRegistry(), () => newest);
  const shareId = access.shareAll().shareId!;
  const waits = [
    access.wait({ shareId }, 0, 1000),
    access.wait({ shareId }, 0, 1000),
    access.wait({ shareId }, 0, 1000),
    access.wait({ shareId }, 0, 1000),
  ];
  await assert.rejects(access.wait({ shareId }, 0, 1000), (error: Error & { code?: string }) => error.code === 'BUSY');
  store.add({ id: ++newest, serverId: 'api', sessionId: 'a', level: 'info' });
  for (const result of await Promise.all(waits))
    assert.deepEqual(
      result.events.map((event) => event.id),
      [1],
    );
  assert.deepEqual(
    (await access.wait({ shareId }, 0, 100)).events.map((event) => event.id),
    [1],
    'finished waits free their slot',
  );
});

test('a removed source leaves a selected share, and sharing ends when none is left', () => {
  const { access } = fixture();
  access.share(['api', 'web']);
  const revision = access.status().revision;
  access.forgetSource('api');
  assert.equal(access.status().active, true);
  assert.deepEqual(
    access.status().sources.map((source) => source.id),
    ['web'],
  );
  assert.ok(access.status().revision > revision, 'agents see the share changed');
  access.forgetSource('web');
  assert.equal(access.status().active, false, 'nothing selected is left to share');
  access.shareAll();
  access.forgetSource('api');
  assert.equal(access.status().active, true, 'sharing everything follows what is retained instead');
});

test('an agent can ask for one summary instead of the analysis', () => {
  const store = new LogStore(20_000, 100 * 1024 * 1024);
  for (let id = 1; id <= 12_000; id++)
    store.add({
      id,
      serverId: 'api',
      sessionId: 'run',
      level: id % 4 ? 'info' : 'error',
      message: `request ${id}`,
      fields: { route: `/r${id % 3}`, durationMs: id % 100 },
    });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 12_000);
  const shareId = access.shareAll().shareId!;
  const analyze = (input: object) => access.analyze({ shareId, ...input }) as any;
  const result = analyze({ query: 'level:error', aggregate: '| count by route' });
  assert.deepEqual(Object.keys(result), ['aggregate', 'coverage']);
  assert.deepEqual(result.coverage, { matched: 3000, analyzed: 3000, limited: false });
  assert.equal(result.aggregate.stage.text, 'count by route');
  assert.equal(result.aggregate.matched, 3000);
  assert.equal(result.aggregate.groups.length, 3);
  assert.equal(result.aggregate.series, undefined);
  assert.deepEqual(analyze({ query: 'level:error | count by route' }), result, 'or at the end of the query');
  assert.deepEqual(analyze({ aggregate: 'max(durationMs)' }).coverage, {
    matched: 12_000,
    analyzed: 10_000,
    limited: true,
  });
  assert.equal(analyze({ query: 'level:error | count', changedOnly: true }).aggregate.matched, 0);
  assert.equal(analyze({}).aggregate, undefined);

  const refused = (run: () => unknown, message: RegExp) =>
    assert.throws(
      run,
      (error: unknown) =>
        error instanceof AgentAccessError && error.code === 'INVALID_INPUT' && message.test(error.message),
    );
  refused(() => analyze({ aggregate: 'median(durationMs)' }), /Unknown function/);
  refused(() => analyze({ aggregate: '' }), /such as count by route/);
  refused(() => analyze({ aggregate: 5 }), /such as count by route/);
  refused(() => analyze({ query: '| count', aggregate: 'count' }), /not in both/);
  refused(() => analyze({ query: '| p95' }), /p95 needs a field/);
  refused(
    () => access.search({ shareId, query: 'level:error | count by route' }),
    /filters only.*logline_analyze_logs/,
  );
});

test('a summary is refused by the tools that return logs', async () => {
  const { access } = fixture();
  const shareId = access.shareAll().shareId!;
  await assert.rejects(access.wait({ shareId, query: '| count' }, 0, 10), /filters only/);
  await assert.rejects(access.fetchProduction({ shareId, connectionId: 'prod', query: '| count' }), /filters only/);
});

test('an agent’s summary is of the logs as redacted, and fits a tool result', () => {
  const store = new LogStore();
  const key = ['AKIA', 'Q'.repeat(16)].join('');
  for (let id = 1; id <= 60; id++)
    store.add({
      id,
      serverId: 'api',
      sessionId: 'run',
      level: 'info',
      message: `used ${key} ${id % 2}`,
      raw: `{"password":"hunter${id}"}`,
      fields: {
        password: `hunter${id}`,
        'credentials.pin': 1000 + id,
        pin: 1000 + id,
        ssn: 5000 + id,
        wide: `${id} ${'漢'.repeat(400)}`,
        wider: `${id} ${'字'.repeat(400)}`,
        widest: `${id} ${'語'.repeat(400)}`,
      },
    });
  const access = new AgentLogAccess(store, new SessionRegistry(), () => 60, { fields: ['ssn'] });
  const shareId = access.shareAll().shareId!;
  const aggregate = (text: string) => (access.analyze({ shareId, aggregate: text }) as any).aggregate;
  assert.deepEqual(aggregate('count by password').groups, [{ values: ['[REDACTED]'], value: 60, events: 60 }]);
  assert.deepEqual(
    aggregate('count by message').groups.map((group: any) => group.values[0]),
    ['used [REDACTED] 0', 'used [REDACTED] 1'],
  );
  // A redacted number is no number, under its own name or the short one it also has.
  for (const field of ['credentials.pin', 'pin', 'ssn']) {
    const result = aggregate(`max(${field})`);
    assert.deepEqual(result.groups, [{ values: [], value: null, events: 0 }], field);
    assert.deepEqual(result.missing, [{ field, events: 60 }]);
  }
  const wide = access.analyze({ shareId, aggregate: 'count by wide, wider, widest' }) as any;
  assert.ok(!('error' in JSON.parse(boundedText(wide))));
  assert.ok(wide.aggregate.groups.length < 50 && wide.aggregate.groups.length > 5);
  assert.equal(wide.aggregate.omitted.groups, 60 - wide.aggregate.groups.length);
});
