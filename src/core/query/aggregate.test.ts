import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLogLine } from '../log-event';
import { LogStore } from '../log-store';
import type { LogEvent } from '../types';
import { AGGREGATE_LIMITS, aggregateEvents, type AggregateOptions } from './aggregate';
import { parseStage } from './stage';

const start = Date.UTC(2026, 0, 1);
let nextId = 0;
const log = (fields: LogEvent['fields'], extra: Partial<LogEvent> = {}): LogEvent => {
  const id = ++nextId;
  return { id, level: 'info', message: `event ${id}`, timestampMs: start + id * 1000, fields, ...extra };
};
const summarize = (events: LogEvent[], stage: string, options?: AggregateOptions) =>
  aggregateEvents(events, parseStage(stage).stage!, options);
const rows = (result: ReturnType<typeof summarize>) =>
  result.groups.map(({ values, value, events }) => [...values, value, events]);

test('counts by a field, largest first, and says how many logs lack it', () => {
  const events = [
    log({ route: '/b' }),
    log({ route: '/a' }),
    log({ route: '/a' }),
    log({ route: '/c' }),
    log({}),
    log({ route: '' }),
  ];
  const result = summarize(events, 'count by route');
  assert.deepEqual(rows(result), [
    ['/a', 2, 2],
    ['', 1, 1],
    ['/b', 1, 1],
    ['/c', 1, 1],
  ]);
  assert.deepEqual(
    { ...result, groups: [] },
    {
      stage: { fn: 'count', by: ['route'], text: 'count by route' },
      matched: 6,
      counted: 5,
      lacking: 1,
      missing: [{ field: 'route', events: 1 }],
      groups: [],
      totalGroups: 4,
    },
  );
});

test('each function measures the numbers of its field', () => {
  // 1 to 100, one written as text, and values that are no number.
  const events = [
    ...Array.from({ length: 100 }, (_, index) => log({ ms: index === 41 ? '42' : index + 1 })),
    log({ ms: 'slow' }),
    log({ ms: '' }),
    log({}),
  ];
  const value = (fn: string) => summarize(events, `${fn}(ms)`).groups[0].value;
  assert.deepEqual(['sum', 'avg', 'min', 'max', 'p50', 'p95', 'p99'].map(value), [5050, 50.5, 1, 100, 51, 96, 100]);
  const result = summarize(events, 'avg(ms)');
  assert.deepEqual(result.groups, [{ values: [], value: 50.5, events: 100 }]);
  assert.deepEqual([result.matched, result.counted, result.lacking], [103, 100, 3]);
  assert.deepEqual(result.missing, [{ field: 'ms', events: 3 }]);
  assert.deepEqual(rows(summarize([log({ ms: -5 }), log({ ms: -2 })], 'max(ms)')), [[-2, 2]], 'below zero');
});

test('a summary without groups always answers with one row', () => {
  assert.deepEqual(summarize([], 'count').groups, [{ values: [], value: 0, events: 0 }]);
  assert.deepEqual(summarize([log({})], 'sum(ms)').groups, [{ values: [], value: null, events: 0 }]);
  assert.deepEqual(summarize([], 'count by route').groups, []);
});

test('fields are found by their aliases, tags, and event properties, as a search finds them', () => {
  const events = [
    log({ statusCode: 500, 'service.name': 'api', duration_ms: 10 }),
    log({ status: 500, service: 'api', durationMs: 30 }),
    log({ status: '500', service: 'web', responseTime: 50, tags: 'env:prod' }, { level: 'error', server: 'npm' }),
  ];
  assert.deepEqual(rows(summarize(events, 'count by status')), [['500', 3, 3]]);
  assert.deepEqual(rows(summarize(events, 'max(durationMs) by service')), [
    ['web', 50, 1],
    ['api', 30, 2],
  ]);
  assert.deepEqual(rows(summarize(events, 'count by env')), [['prod', 1, 1]]);
  assert.deepEqual(rows(summarize(events, 'count by server, level')), [['npm', 'error', 1, 1]]);
});

test('groups by several fields keep each combination apart, and count each field that is missing', () => {
  const events = [
    log({ a: 'x,1', b: 'y' }),
    log({ a: 'x', b: '1,y' }),
    log({ a: 'x', b: '1,y' }),
    log({ a: true, b: 1 }),
    log({ a: 'x' }),
    log({}),
  ];
  const result = summarize(events, 'count by a, b');
  assert.deepEqual(rows(result), [
    ['x', '1,y', 2, 2],
    ['true', '1', 1, 1],
    ['x,1', 'y', 1, 1],
  ]);
  assert.equal(result.lacking, 2);
  assert.deepEqual(result.missing, [
    { field: 'a', events: 1 },
    { field: 'b', events: 2 },
  ]);
});

test('field names and values that JavaScript objects have are data', () => {
  const event = parseLogLine('{"__proto__":"p","constructor":"c","ms":1}', 'stdout', 1, new Date(start));
  assert.deepEqual(rows(summarize([log({})], 'count by constructor')), [], 'no log has it');
  assert.deepEqual(rows(summarize([log({})], 'count by __proto__, toString')), []);
  assert.deepEqual(rows(summarize([event], 'count by constructor')), [['c', 1, 1]]);
  assert.deepEqual(rows(summarize([log({ k: '__proto__' }), log({ k: 'constructor' })], 'count by k')), [
    ['__proto__', 1, 1],
    ['constructor', 1, 1],
  ]);
});

test('says what is left out of the groups listed, tracked, and shown', () => {
  const events = Array.from({ length: AGGREGATE_LIMITS.tracked + 100 }, (_, index) => log({ key: `k${index}` }));
  events.push(log({ key: 'k5000' }), log({ key: 'x'.repeat(5000) }));
  const result = summarize(events, 'count by key', { limit: 10 });
  assert.equal(result.groups.length, 10);
  assert.deepEqual(rows(result)[0], ['k5000', 2, 2]);
  assert.equal(result.totalGroups, AGGREGATE_LIMITS.tracked);
  // The two newest logs and the 4,999 other groups before them are tracked; the oldest 101 logs are not.
  assert.equal(result.untracked, 101);
  const listed = result.groups.reduce((sum, group) => sum + group.events, 0);
  assert.deepEqual(result.omitted, { groups: AGGREGATE_LIMITS.tracked - 10, events: result.counted - listed });
  assert.equal(result.matched, result.counted + result.lacking + result.untracked!);
  const long = summarize([log({ key: 'x'.repeat(5000) }), log({ key: `${'x'.repeat(5000)}y` })], 'count by key');
  assert.deepEqual(
    long.groups.map((group) => [group.values[0].length, group.truncated, group.value]),
    [
      [200, true, 1],
      [200, true, 1],
    ],
    'cut only once grouped',
  );
  assert.equal(summarize(events, 'count by key', { limit: 1e6 }).groups.length, AGGREGATE_LIMITS.maxGroups);
});

test('the listed groups come over time, in equal buckets with gaps where nothing was measured', () => {
  const at = (ms: number, fields: LogEvent['fields']) => log(fields, { timestampMs: start + ms });
  const events = [at(0, { s: 'a', ms: 10 }), at(1, { s: 'a', ms: 30 }), at(3000, { s: 'b', ms: 5 })];
  const average = summarize(events, 'avg(ms) by s', { series: true });
  assert.deepEqual(average.series, { from: start, to: start + 3000, bucketMs: 100, buckets: 30, outside: 0 });
  assert.deepEqual(average.groups[0].buckets, [20, ...Array<null>(29).fill(null)]);
  assert.deepEqual(average.groups[1].buckets, [...Array<null>(29).fill(null), 5]);
  const count = summarize([...events, log({ s: 'a' }, { timestampMs: undefined })], 'count by s', { series: true });
  assert.deepEqual(count.groups[0].buckets?.slice(0, 2), [2, 0]);
  assert.equal(count.series?.outside, 1, 'a log without a time');
  assert.deepEqual(summarize(events, 'sum(ms) by s', { series: true }).groups[0].buckets?.slice(0, 2), [40, 0]);
  assert.deepEqual(summarize(events, 'p95(ms)', { series: true }).groups[0].buckets?.[0], 30);
  const many = Array.from({ length: 300 }, (_, index) => log({ s: `s${index}`, ms: index / 7 }));
  const { groups } = summarize(many, 'avg(ms) by s', { series: true, limit: 200 });
  assert.equal(groups.filter((group) => group.buckets).length, AGGREGATE_LIMITS.maxGroups);
  assert.equal(
    groups[0].buckets?.find((value) => value !== null),
    42.7143,
    'to six digits',
  );
  const undated = summarize([log({}, { timestampMs: undefined })], 'count', { series: true });
  assert.equal(undated.series, undefined);
  assert.equal(undated.groups[0].buckets, undefined);
  assert.equal(summarize(events, 'count', { series: true, from: start + 1, to: start + 2 }).series?.outside, 2);
});

test('the store summarizes what the rows of the same search and filters are', () => {
  const store = new LogStore();
  for (let id = 1; id <= 6; id++)
    store.add({
      id,
      level: id % 2 ? 'error' : 'info',
      serverId: id < 5 ? 'api' : 'web',
      message: 'request',
      timestampMs: start + id,
      fields: { route: `/${id % 3}` },
    });
  const query = 'level:error | count by route';
  assert.deepEqual(rows(store.aggregate({ query })), [
    ['/0', 1, 1],
    ['/1', 1, 1],
    ['/2', 1, 1],
  ]);
  assert.equal(store.page({ query }).matched, 3, 'rows show what the filters match');
  assert.equal(store.page({ query: '| count' }).matched, 6);
  assert.equal(store.exportEvents({ query }).length, 3);
  assert.equal(store.aggregate({ query, serverId: 'api' }).matched, 2);
  assert.equal(store.aggregate({ query: '| count', levels: ['info'], from: start + 3 }).matched, 2);
  assert.ok(store.aggregate({ query }).series);
  assert.throws(() => store.aggregate({ query: 'level:error' }), /End the search with a summary/);
  assert.throws(() => store.aggregate(), /End the search with a summary/);
  assert.throws(() => store.aggregate({ query: '| median(x)' }), /Unknown function/);
  assert.throws(() => store.page({ query: '| median(x)' }), /Unknown function/);
  assert.throws(() => store.aggregate({ query: `${'a'.repeat(250)} | count` }), /at most 256 characters/);
  const { series } = store.analysis({ series: [{ id: 's', query, measure: 'count' }] });
  assert.equal(
    series?.[0].buckets.reduce((sum, count) => sum + count, 0),
    3,
    'a charted search counts its filters',
  );
});
