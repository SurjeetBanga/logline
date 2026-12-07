import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ingestion } from '../capture/ingestion';
import { RuntimeState } from '../capture/runtime-state';
import { SessionRegistry } from '../capture/session-registry';
import { LogStore } from '../core/log-store';
import { parseViewRequest, type ViewRequest } from '../protocol/messages';
import { buildSnapshot, type SnapshotSources } from './snapshot';

type SnapshotRequest = Extract<ViewRequest, { type: 'snapshot' }>;

function harness(maxRows = 5000) {
  const store = new LogStore(maxRows);
  const ingestion = new Ingestion(store, () => undefined);
  const add = (count: number, level = 'info') => {
    for (let i = 0; i < count; i++)
      ingestion.accept(
        JSON.stringify({
          level,
          message: `line ${ingestion.sequence + 1}`,
          f1: 1,
          f2: 2,
          f3: 3,
          f4: 4,
          f5: 5,
          f6: 6,
          f7: 7,
        }),
        'stdout',
        { serverId: 'api', server: 'API', sessionId: 'run' },
      );
  };
  let linksVersion = 'links-1';
  const sources = (): SnapshotSources => ({
    store,
    ingestion,
    config: { get: (_key, fallback) => fallback },
    registry: new SessionRegistry(),
    state: new RuntimeState(() => undefined),
    persistence: { persistDropped: 0 } as SnapshotSources['persistence'],
    searches: { savedSearches: () => [] } as unknown as SnapshotSources['searches'],
    running: true,
    guideStatus: { version: '', unread: false },
    agentAccess: { status: () => ({ active: false, sources: [] }) } as unknown as SnapshotSources['agentAccess'],
    rowLinksVersion: linksVersion,
  });
  const snapshot = (request: Omit<SnapshotRequest, 'type'> = {}) =>
    buildSnapshot({ type: 'snapshot', ...request }, sources());
  return {
    store,
    add,
    snapshot,
    sources,
    setLinksVersion: (value: string) => {
      linksVersion = value;
    },
  };
}

test('a refresh sends only the rows after the ones the view holds', () => {
  const h = harness();
  h.add(1500);
  const full = h.snapshot();
  assert.equal(full.events!.length, 1000);
  assert.equal(full.keep, undefined);
  const have = { last: full.events!.at(-1)!.id, count: 1000, version: full.rowsVersion! };
  h.add(3);
  const partial = h.snapshot({ have });
  assert.deepEqual(
    partial.events!.map((event) => event.id),
    [1501, 1502, 1503],
  );
  assert.equal(partial.keep, 997, 'the three oldest held rows left the newest page');
  assert.equal(partial.keepFirst, 504);
  assert.equal(partial.matched, 1503);
  const idle = h.snapshot({ have: { ...have, last: 1503 } });
  assert.deepEqual(idle.events, []);
  assert.equal(idle.keep, 1000);
});

test('a refresh sends the whole page when held rows cannot be continued', () => {
  const h = harness();
  h.add(50);
  const full = h.snapshot();
  const have = { last: 50, count: 50, version: full.rowsVersion! };
  h.add(5);
  // Each case changes something the held rows depended on.
  assert.equal(h.snapshot({ have, sort: 'message' }).keep, undefined, 'a sorted page');
  assert.equal(h.snapshot({ have, query: 'last:5m' }).keep, undefined, 'a window that moves with the clock');
  assert.equal(h.snapshot({ have, page: 1 }).keep, undefined, 'a deeper page that slides with new events');
  assert.equal(h.snapshot({ have, columns: ['f7'] }).keep, undefined, 'different projected columns');
  assert.equal(h.snapshot({ have: { ...have, last: 9999 } }).keep, undefined, 'a row the page does not have');
  assert.equal(h.snapshot({ have: { ...have, count: 10 } }).keep, undefined, 'more rows kept than the view holds');
  h.setLinksVersion('links-2');
  assert.equal(h.snapshot({ have }).keep, undefined, 'statement links or findings changed');
  h.setLinksVersion('links-1');
  assert.equal(h.snapshot({ have }).keep, 50);
  // A fixed history boundary can be continued on any page.
  assert.equal(h.snapshot({ have: { ...have, last: 40, count: 40 }, before: 40 }).keep, 40);
});

test('snapshot requests accept only well-formed held rows', () => {
  const parse = (have: unknown) => (parseViewRequest({ type: 'snapshot', have }) as SnapshotRequest).have;
  assert.deepEqual(parse({ last: 5, count: 2, version: 'v', extra: true }), { last: 5, count: 2, version: 'v' });
  for (const have of [
    undefined,
    null,
    'x',
    { last: 1.5, count: 1, version: 'v' },
    { last: 1, count: 0, version: 'v' },
    { last: 1, count: 1 },
  ]) {
    assert.equal(parse(have), undefined);
  }
});

test('saved connections are listed as sources before they have runs', () => {
  const h = harness();
  h.add(1);
  const connection = {
    id: 'app',
    sourceId: 'conn:app',
    label: 'SQLite · app',
    type: 'sqlite' as const,
    mapped: true,
    sql: true,
    watching: [],
    agents: false,
    tailing: false,
  };
  const without = h.snapshot();
  assert.equal(without.connections, undefined);
  const snapshot = buildSnapshot(
    { type: 'snapshot' },
    {
      store: h.store,
      ingestion: new Ingestion(h.store, () => undefined),
      config: { get: (_key, fallback) => fallback },
      registry: new SessionRegistry(),
      state: new RuntimeState(() => undefined),
      persistence: { persistDropped: 0 } as SnapshotSources['persistence'],
      searches: { savedSearches: () => [] } as unknown as SnapshotSources['searches'],
      running: false,
      guideStatus: { version: '', unread: false },
      agentAccess: { status: () => ({ active: false, sources: [] }) } as unknown as SnapshotSources['agentAccess'],
      connections: [connection],
    },
  );
  assert.deepEqual(snapshot.connections, [connection]);
  assert.deepEqual(
    snapshot.servers.map((server) => [server.id, server.label, server.status]),
    [
      ['conn:app', 'SQLite · app', 'idle'],
      ['api', 'API', 'idle'],
    ],
  );
});

test('the snapshot carries the span revision so a trace view knows when to load again', () => {
  const h = harness();
  assert.equal('tracesRevision' in h.snapshot(), false, 'no spans, no revision');
  const withSpans = (spans: SnapshotSources['spans']) => buildSnapshot({ type: 'snapshot' }, { ...h.sources(), spans });
  assert.equal('tracesRevision' in withSpans({ traceCount: 0, revision: 0 }), false);
  const first = withSpans({ traceCount: 2, revision: 5 });
  assert.deepEqual([first.traceCount, first.tracesRevision], [2, 5]);
  assert.equal(withSpans({ traceCount: 2, revision: 6 }).tracesRevision, 6);
});

test('rows carry the highlight rule they match, and held rows are not reused when the rules change', () => {
  const h = harness();
  h.add(3);
  const plain = h.snapshot();
  assert.ok(plain.events!.every((event) => event.highlight === undefined));
  const rules = ['message:"line 2"', 'level:info'];
  const lit = h.snapshot({ highlights: rules });
  assert.deepEqual(
    lit.events!.map((event) => event.highlight),
    [1, 0, 1],
  );
  assert.notEqual(lit.rowsVersion, plain.rowsVersion);
  const other = h.snapshot({ highlights: ['level:info'] });
  assert.notEqual(other.rowsVersion, lit.rowsVersion);
  assert.equal(h.snapshot({ highlights: rules }).rowsVersion, lit.rowsVersion);
  const have = { last: lit.events!.at(-1)!.id, count: 3, version: plain.rowsVersion! };
  assert.equal(h.snapshot({ highlights: rules, have }).keep, undefined, 'rows held without rules are sent again');
  assert.equal(h.snapshot({ highlights: [] }).rowsVersion, plain.rowsVersion);
});
