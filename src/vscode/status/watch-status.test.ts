import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from '../../core/log-store';
import type { SavedSearch } from '../../storage/saved-searches';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const { WatchStatus } = withVscode(fake.vscode, () => require('./watch-status') as typeof import('./watch-status'));

function setup() {
  fake.messages.clear();
  const store = new LogStore();
  const state = { generation: 0, searches: [] as SavedSearch[] };
  let changes = 0;
  const status = new WatchStatus({
    store,
    generation: () => state.generation,
    searches: () => state.searches,
    changed: () => changes++,
  });
  let id = 0;
  const log = (level: string, message = level, serverId = 'api') =>
    store.add({ id: ++id, level, serverId, server: serverId, sessionId: 'run', message });
  const watch = (searchId: string, query: string, extra: Partial<SavedSearch> = {}) => {
    state.searches = [
      ...state.searches.filter((search) => search.id !== searchId),
      { id: searchId, name: `Search ${searchId}`, query, watch: true, createdAt: 1, lastUsedAt: 1, ...extra },
    ];
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { status, store, state, log, watch, settle, changes: () => changes };
}

test('only logs that arrive after the first look are counted, for each watched search', () => {
  const h = setup();
  h.log('error', 'restored from disk');
  h.watch('a', 'level:error');
  h.watch('b', 'disk');
  h.status.refresh();
  assert.equal(h.status.total, 0, 'what was retained before is not new');
  h.log('error', 'boom');
  h.log('info', 'fine');
  h.log('error', 'disk full');
  h.status.refresh();
  assert.equal(h.status.count('a'), 2);
  assert.equal(h.status.count('b'), 1);
  assert.equal(h.status.count('missing'), 0);
  assert.equal(h.status.total, 3);
  h.status.refresh();
  assert.equal(h.status.total, 3, 'a log is counted once');
  assert.ok(h.changes() > 0);
  h.status.dispose();
});

test('levels, source, and query all narrow what a watch counts', () => {
  const h = setup();
  h.watch('levels', '', { levels: ['warn'] });
  h.watch('source', 'slow', { serverId: 'worker' });
  h.watch('query', 'service:api', { levels: ['error'] });
  h.status.refresh();
  h.log('warn', 'a');
  h.log('error', 'slow', 'worker');
  h.log('warn', 'slow', 'worker');
  h.log('error', 'slow');
  h.status.refresh();
  assert.equal(h.status.count('levels'), 2);
  assert.equal(h.status.count('source'), 2);
  assert.equal(h.status.count('query'), 0, 'a query that matches none counts none');
  h.status.dispose();
});

test('a search whose regular expression does not compile matches nothing', () => {
  const h = setup();
  h.watch('bad', '/(unclosed/');
  h.watch('good', 'boom');
  h.status.refresh();
  h.log('error', '(unclosed');
  h.log('error', 'boom');
  h.status.refresh();
  assert.equal(h.status.count('bad'), 0);
  assert.equal(h.status.count('good'), 1);
  h.status.dispose();
});

test('a new or changed watch counts from now, and one no longer watched is forgotten', () => {
  const h = setup();
  h.watch('a', 'level:error');
  h.status.refresh();
  h.log('error');
  h.status.refresh();
  assert.equal(h.status.count('a'), 1);
  // Watching another search counts only what arrives from now.
  h.watch('b', 'level:error');
  h.status.refresh();
  assert.equal(h.status.count('b'), 0);
  assert.equal(h.status.count('a'), 1, 'the other watch keeps its count');
  h.log('error');
  h.status.refresh();
  assert.deepEqual([h.status.count('a'), h.status.count('b')], [2, 1]);
  // Changing a watched search starts its count again.
  h.watch('a', 'level:fatal');
  h.status.refresh();
  assert.equal(h.status.count('a'), 0);
  h.log('fatal');
  h.status.refresh();
  assert.equal(h.status.count('a'), 1);
  // An unchanged search, even re-saved, keeps its count.
  h.watch('a', 'level:fatal');
  h.status.refresh();
  assert.equal(h.status.count('a'), 1);
  // Stopping the watch, and deleting a search, drop the counts.
  h.state.searches = h.state.searches.map((search) => (search.id === 'a' ? { ...search, watch: false } : search));
  h.status.refresh();
  assert.equal(h.status.count('a'), 0);
  h.state.searches = [];
  h.status.refresh();
  assert.equal(h.status.total, 0);
  h.status.dispose();
});

test('clearing the logs resets the counts, and later logs count again', () => {
  const h = setup();
  h.watch('a', 'level:error');
  h.status.refresh();
  h.log('error');
  h.status.refresh();
  assert.equal(h.status.total, 1);
  h.store.clear();
  h.state.generation++;
  h.status.refresh();
  assert.equal(h.status.total, 0);
  h.log('error');
  h.status.refresh();
  assert.equal(h.status.count('a'), 1);
  h.status.dispose();
});

test('seen starts one search count again, and tells the views only when something changed', () => {
  const h = setup();
  h.watch('a', 'level:error');
  h.watch('b', 'level:error');
  h.status.refresh();
  h.log('error');
  h.status.refresh();
  const before = h.changes();
  h.status.seen('a');
  assert.deepEqual([h.status.count('a'), h.status.count('b')], [0, 1]);
  assert.equal(h.changes(), before + 1);
  h.status.seen('a');
  assert.equal(h.changes(), before + 1, 'nothing changed the second time');
  h.status.dispose();
});

test('new matches are counted, never announced in a notification', async () => {
  const h = setup();
  h.watch('a', 'level:error');
  h.status.refresh();
  h.log('error');
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.equal(h.status.count('a'), 2);
  assert.deepEqual(fake.messages.said, []);
  h.status.dispose();
});

test('dispose stops the timer and later refreshes do nothing', () => {
  const h = setup();
  h.watch('a', 'level:error');
  h.status.refresh();
  h.status.dispose();
  h.log('error');
  h.status.refresh();
  assert.equal(h.status.total, 0);
});

test('a watched search with a summary counts what its filters match', () => {
  const h = setup();
  h.watch('a', 'level:error | count by route');
  h.watch('b', 'level:error | median(x)');
  h.status.refresh();
  h.log('error');
  h.log('info');
  h.status.refresh();
  assert.equal(h.status.count('a'), 1);
  assert.equal(h.status.count('b'), 0, 'a summary that does not read matches nothing');
});
