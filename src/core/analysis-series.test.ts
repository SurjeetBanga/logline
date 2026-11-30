import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SERIES, parseSeries } from './analysis-limits';
import { createSeries } from './analysis-series';
import { analyzeEvents } from './log-analysis';
import { LogStore } from './log-store';
import type { LogEvent } from './types';

const start = Date.parse('2026-11-01T12:00:00Z');
/** An event `second` seconds into the range, with fields. */
function event(id: number, second: number, message: string, fields: Record<string, unknown> = {}, level = 'info') {
  return { id, level, message, raw: message, timestamp: '', timestampMs: start + second * 1000, fields } as LogEvent;
}

// 30 seconds, one bucket a second: each event lands in the bucket of its second.
const range = { from: start, to: start + 30_000 };

test('a count series counts the events its search matches in each bucket, aligned with rate', () => {
  const events = [
    event(1, 0, 'cache miss for user'),
    event(2, 0, 'cache hit'),
    event(3, 5, 'cache miss again'),
    event(4, 5, 'cache miss once more'),
    event(5, 29, 'other'),
  ];
  const result = analyzeEvents(events, { ...range, series: [{ id: 'a', query: 'miss', measure: 'count' }] });
  const series = result.series![0];
  assert.equal(series.id, 'a');
  assert.equal(series.buckets.length, result.rate.length);
  assert.equal(series.buckets[0], 1);
  assert.equal(series.buckets[5], 2);
  assert.equal(
    series.buckets.reduce((sum, value) => sum + value, 0),
    3,
  );
  assert.equal(series.anomalous.length, 30);
  assert.equal(series.counts, undefined, 'a count needs no counts beside it');
  assert.equal(result.rate[5].count, 2);
});

test('a series without a search counts every event, as volume does', () => {
  const events = [event(1, 0, 'a'), event(2, 3, 'b'), event(3, 3, 'c')];
  const result = analyzeEvents(events, { ...range, series: [{ id: 'all', measure: 'count' }] });
  assert.deepEqual(
    result.series![0].buckets,
    result.rate.map((item) => item.count),
  );
});

test('avg, p95, and max read a numeric field, aliases included, among the matching events', () => {
  const events = [
    event(1, 1, 'GET /a', { durationMs: 10, path: '/a' }),
    event(2, 1, 'GET /a', { duration: 30, path: '/a' }),
    event(3, 1, 'GET /b', { durationMs: 1000, path: '/b' }),
    event(4, 2, 'GET /a', { durationMs: 'n/a', path: '/a' }),
    ...Array.from({ length: 20 }, (_, i) => event(10 + i, 4, 'GET /a', { durationMs: i + 1, path: '/a' })),
  ];
  const result = analyzeEvents(events, {
    ...range,
    series: [
      { id: 'avg', query: 'path:/a', field: 'durationMs', measure: 'avg' },
      { id: 'p95', query: 'path:/a', field: 'durationMs', measure: 'p95' },
      { id: 'max', field: 'durationMs', measure: 'max' },
    ],
  });
  const [avg, p95, max] = result.series!;
  assert.equal(avg.buckets[1], 20);
  assert.equal(avg.counts![1], 2);
  assert.equal(avg.buckets[2], 0, 'a value that is not a number is not counted');
  assert.equal(avg.counts![2], 0);
  assert.equal(avg.buckets[4], 10.5);
  assert.equal(p95.buckets[4], 20);
  assert.equal(p95.buckets[1], 30);
  assert.equal(max.buckets[1], 1000, 'without a search, every event is read');
  assert.equal(max.buckets[4], 20);
  assert.equal(max.buckets[0], 0, 'a bucket with no values is 0');
});

test('a series matches exactly the events the Logs search shows for its query', () => {
  const store = new LogStore();
  const messages = ['Cache MISS', 'cache hit', 'timeout calling db', 'retry 2 of 5', 'cache miss on key'];
  for (let id = 1; id <= 300; id++)
    store.add(
      event(
        id,
        id % 30,
        messages[id % messages.length],
        { region: id % 3 ? 'eu' : 'us', ms: id % 7 },
        id % 11 ? 'info' : 'error',
      ),
    );
  for (const query of ['cache miss', 'region:us level:error', '/retry \\d/', 'cache OR timeout', '-region:eu ms:>3']) {
    const filtered = store.analysis({ ...range, query });
    const charted = store.analysis({ ...range, series: [{ id: 'q', query, measure: 'count' }] });
    assert.deepEqual(
      charted.series![0].buckets,
      filtered.rate.map((item) => item.count),
      query,
    );
  }
});

test('a series with an invalid search is empty and says why, and the rest of the analysis is unharmed', () => {
  const events = [event(1, 0, 'a'), event(2, 1, 'b')];
  const result = analyzeEvents(events, {
    ...range,
    series: [
      { id: 'bad', query: '/(unclosed/', measure: 'count' },
      { id: 'good', measure: 'count' },
    ],
  });
  const [bad, good] = result.series!;
  assert.ok(bad.error);
  assert.ok(bad.buckets.every((value) => value === 0));
  assert.equal(good.buckets[0], 1);
  assert.equal(result.summary?.events, 2);
});

test('a zoomed range buckets a series over the window, leaving out what falls outside it', () => {
  const events = Array.from({ length: 60 }, (_, i) => event(i + 1, i, i % 2 ? 'odd one' : 'even one'));
  const window = { from: start + 10_000, to: start + 19_999 };
  const result = analyzeEvents(events, { ...window, series: [{ id: 'odd', query: 'odd', measure: 'count' }] });
  const total = result.series![0].buckets.reduce((sum, value) => sum + value, 0);
  assert.equal(total, 5);
  assert.equal(result.series![0].buckets.length, result.rate.length);
  assert.deepEqual(
    result.series![0].buckets.map((value, index) => value <= result.rate[index].count),
    Array(30).fill(true),
  );
});

test('a spike in a series is flagged like a spike in volume', () => {
  const events = [
    ...Array.from({ length: 30 }, (_, i) => event(i + 1, i, 'steady')),
    ...Array.from({ length: 12 }, (_, i) => event(100 + i, 20, 'retry')),
  ];
  const result = analyzeEvents(events, { ...range, series: [{ id: 'r', query: 'retry', measure: 'count' }] });
  assert.deepEqual(
    result.series![0].anomalous.flatMap((flag, index) => (flag ? [index] : [])),
    [20],
  );
});

test('no series asked for leaves the result without series', () => {
  assert.equal(createSeries(undefined, 30), undefined);
  assert.equal(createSeries([], 30), undefined);
  assert.equal(analyzeEvents([event(1, 0, 'a')]).series, undefined);
});

test('series are read from untrusted input with their limits', () => {
  assert.equal(parseSeries(undefined), undefined);
  assert.equal(parseSeries('count'), undefined);
  assert.equal(parseSeries([]), undefined);
  assert.deepEqual(parseSeries([{ id: 'a', query: 'miss', measure: 'count' }]), [
    { id: 'a', query: 'miss', measure: 'count' },
  ]);
  // A count needs no field, and keeps none; the others need one.
  assert.deepEqual(parseSeries([{ id: 'a', field: 'ms', measure: 'count' }]), [{ id: 'a', measure: 'count' }]);
  assert.equal(parseSeries([{ id: 'a', measure: 'avg' }]), undefined);
  assert.deepEqual(parseSeries([{ id: 'a', field: 'http.duration_ms', measure: 'p95' }]), [
    { id: 'a', field: 'http.duration_ms', measure: 'p95' },
  ]);
  for (const bad of [
    { id: '', measure: 'count' },
    { id: 'x'.repeat(41), measure: 'count' },
    { id: 'a', measure: 'sum' },
    { id: 'a', query: 'q'.repeat(501), measure: 'count' },
    { id: 'a', query: 3, measure: 'count' },
    { id: 'a', field: '1st', measure: 'max' },
    { id: 'a', field: 'a b', measure: 'max' },
    { id: 'a', field: 7, measure: 'max' },
    null,
    'a',
  ])
    assert.equal(parseSeries([bad]), undefined, JSON.stringify(bad));
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, measure: 'count' }));
  assert.equal(parseSeries(many)?.length, MAX_SERIES);
  assert.equal(parseSeries([...many.slice(0, 2), many[0]])?.length, 2, 'an id is used once');
});
