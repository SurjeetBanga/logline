import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from '../../core/log-store';
import type { SavedSearch } from '../../storage/saved-searches';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const { WatchStatus, WATCH_NUDGE_GAP_MS } = withVscode(
  fake.vscode,
  () => require('./watch-status') as typeof import('./watch-status'),
);

function setup(options: { visible?: boolean } = {}) {
  fake.messages.clear();
  const store = new LogStore();
  const state = { generation: 0, now: 1_000_000, visible: options.visible ?? false, searches: [] as SavedSearch[] };
  const shown: string[] = [];
  const unwatched: string[] = [];
  const steps: string[] = [];
  let changes = 0;
  const status = new WatchStatus({
    store,
    generation: () => state.generation,
    searches: () => state.searches,
    panelVisible: () => state.visible,
    show: async (id) => void shown.push(id),
    unwatch: (id) => {
      unwatched.push(id);
      state.searches = state.searches.map((search) => (search.id === id ? { ...search, watch: false } : search));
    },
    changed: () => changes++,
    nudged: (step) => steps.push(step),
    now: () => state.now,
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
  return { status, store, state, shown, unwatched, steps, log, watch, settle, changes: () => changes };
}

test('only logs that arrive after the first look are counted, for each watched search', () => {
  const h = setup({ visible: true });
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
  const h = setup({ visible: true });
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
  const h = setup({ visible: true });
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
  const h = setup({ visible: true });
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
  const h = setup({ visible: true });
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
  const h = setup({ visible: true });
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

test('a notification is shown only while the Logs panel is hidden, and names the count', async () => {
  const looking = setup({ visible: true });
  looking.watch('a', 'level:error');
  looking.status.refresh();
  looking.log('error');
  looking.status.refresh();
  await looking.settle();
  assert.equal(fake.messages.info.length, 0);
  looking.status.dispose();

  const h = setup();
  h.watch('a', 'level:error');
  h.status.refresh();
  h.log('info');
  h.status.refresh();
  await h.settle();
  assert.equal(fake.messages.info.length, 0, 'logs that match nothing say nothing');
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(fake.messages.info, ['Logline: "Search a" matched 1 new log.']);
  assert.deepEqual(fake.messages.buttons, ['Show', 'Stop Watching']);
  assert.deepEqual(h.steps, ['shown', 'dismissed']);
  h.status.dispose();
});

test('each watched search is announced at most once in the gap, and watches matching together share a notice', async () => {
  const h = setup();
  fake.messages.answer = 'Show';
  h.watch('a', 'level:error');
  h.watch('b', 'level:warn');
  h.status.refresh();
  h.log('error');
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(fake.messages.info, ['Logline: "Search a" matched 2 new logs.']);
  // Within the gap the same watch stays quiet, but another one is announced.
  h.state.now += WATCH_NUDGE_GAP_MS - 1;
  h.log('error');
  h.log('warn');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(fake.messages.info.slice(1), ['Logline: "Search b" matched 1 new log.']);
  // After the gap both are due, and are named in one notice.
  h.state.now += WATCH_NUDGE_GAP_MS;
  h.log('error');
  h.log('warn');
  h.status.refresh();
  await h.settle();
  assert.equal(fake.messages.info.length, 3);
  assert.match(
    fake.messages.info[2],
    /^Logline: "Search a" matched \d+ new logs?, and 1 other watched search matched too\.$/,
  );
  h.status.dispose();
});

test('Show marks the search seen and shows it in the Logs panel', async () => {
  const h = setup();
  fake.messages.answer = 'Show';
  h.watch('a', 'level:error');
  h.watch('b', 'level:error');
  h.status.refresh();
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(h.shown, ['a']);
  assert.equal(h.status.count('a'), 0);
  assert.equal(h.status.count('b'), 1);
  assert.deepEqual(h.steps, ['shown', 'accepted']);
  h.status.dispose();
});

test('Stop Watching unwatches the search and forgets its count', async () => {
  const h = setup();
  fake.messages.answer = 'Stop Watching';
  h.watch('a', 'level:error');
  h.status.refresh();
  h.log('error');
  h.status.refresh();
  await h.settle();
  assert.deepEqual(h.unwatched, ['a']);
  assert.equal(h.status.count('a'), 0);
  assert.deepEqual(h.steps, ['shown', 'never']);
  h.status.dispose();
});

test('closing the notification twice without an answer silences them for the window', async () => {
  const h = setup();
  h.watch('a', 'level:error');
  h.status.refresh();
  for (let i = 0; i < 3; i++) {
    h.state.now += WATCH_NUDGE_GAP_MS;
    h.log('error');
    h.status.refresh();
    await h.settle();
  }
  assert.equal(fake.messages.info.length, 2);
  assert.deepEqual(h.steps, ['shown', 'dismissed', 'shown', 'dismissed']);
  assert.equal(h.status.count('a'), 3, 'counting goes on');
  h.status.dispose();
});

test('dispose stops the timer and later refreshes do nothing', () => {
  const h = setup({ visible: true });
  h.watch('a', 'level:error');
  h.status.refresh();
  h.status.dispose();
  h.log('error');
  h.status.refresh();
  assert.equal(h.status.total, 0);
});
