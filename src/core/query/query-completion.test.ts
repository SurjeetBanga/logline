import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeQuery } from './query-completion';
import { matchesQuery } from './query';
import { LogStore } from '../log-store';

test('completion preserves preceding terms, negation, and quoted values including escaped quotes', () => {
  assert.deepEqual(completeQuery('level:error -ser', ['service'], []), ['level:error -service:']);
  for (const value of ['API west', 'say "hello"', 'c:\\work\\app', '/^literal$/']) {
    const [query] = completeQuery('level:error service:', [], [{ value }]);
    assert.equal(matchesQuery({ id: 1, level: 'error', fields: { service: value } }, query), true);
    assert.equal(matchesQuery({ id: 2, level: 'info', fields: { service: value } }, query), false);
  }
  assert.deepEqual(completeQuery('service:"API west" ', ['status'], []), ['service:"API west" status:']);
});

test('value suggestions read only the selected server index and handle an incomplete quoted value', () => {
  const store = new LogStore();
  store.add({ id: 1, level: 'info', serverId: 'api', fields: { service: 'API west' } });
  store.add({ id: 2, level: 'info', serverId: 'worker', fields: { service: 'worker' } });
  Object.defineProperty(store.find(2)!.fields!, 'service', {
    get() {
      throw new Error('Unrelated server read');
    },
  });
  assert.deepEqual(store.fieldSuggestions('level:info service:"API w', 'API').values, [
    { value: 'API west', count: 1 },
  ]);
});

test('a summary is completed after its |: functions, then its field, by, and the fields to group by', () => {
  const fields = ['durationMs', 'service', 'a b'];
  const complete = (input: string, names = fields) => completeQuery(input, names, []);
  // What follows the | can still be a word or a field to search for.
  assert.deepEqual(complete('level:error | p', ['path']), [
    'level:error | p50(',
    'level:error | p95(',
    'level:error | p99(',
    'level:error | path:',
  ]);
  assert.deepEqual(complete('| ', []).slice(0, 2), ['| count', '| sum(']);
  assert.deepEqual(complete('| count', []), [], 'nothing left to complete');
  assert.deepEqual(complete('a | p95(du', ['durationMs']), ['a | p95(durationMs)']);
  assert.deepEqual(complete('a | p95(durationMs) '), ['a | p95(durationMs) by ']);
  assert.deepEqual(complete('| count b'), ['| count by ']);
  assert.deepEqual(complete('| count by '), ['| count by durationMs', '| count by service']);
  assert.deepEqual(complete('| count by service, d', ['durationMs']), ['| count by service, durationMs']);
  // Not summaries.
  assert.deepEqual(complete('a | b p', ['path']), ['a | b path:']);
  assert.deepEqual(complete('"| count by" s', ['service']), ['"| count by" service:']);
  assert.deepEqual(complete('a | count by a, b, c, s', ['service']), ['a | count by a, b, c, service:']);
});

test('the store suggests field names for a summary by what is typed of them', () => {
  const store = new LogStore();
  store.add({ id: 1, level: 'info', fields: { route: '/a', region: 'eu' } });
  assert.deepEqual(store.fieldSuggestions('level:info | count by ro'), { fields: ['route'], values: [] });
  assert.deepEqual(store.fieldSuggestions('| max(reg').fields, ['region']);
});
