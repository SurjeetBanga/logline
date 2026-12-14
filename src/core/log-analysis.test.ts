import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeEvents,
  findPatterns,
  groupErrors,
  normalizeMessage,
  patternText,
  templateQuery,
  topCounts,
} from './log-analysis';
import { matchesQuery } from './query/query';
import type { LogEvent } from './types';

const start = Date.parse('2026-10-04T12:00:00Z');
let nextId = 0;
function event(message: string, extra: Partial<LogEvent> & { at?: number } = {}): LogEvent {
  const { at = nextId, ...rest } = extra;
  return {
    id: ++nextId,
    level: 'info',
    message,
    raw: message,
    timestamp: '',
    timestampMs: start + at * 1000,
    fields: {},
    ...rest,
  };
}

test('numbers with units do not split one message into many patterns or error groups', () => {
  assert.equal(
    normalizeMessage('timeout after 48ms for order 1234'),
    normalizeMessage('timeout after 1.5s for order 98'),
  );
  assert.equal(normalizeMessage('request 9f1c2d3e-0a1b-4c5d-8e9f-001122334455 done'), 'request <id> done');
  assert.equal(patternText('POST /api/orders/12 completed in 48ms (2 waiting)'), 'POST * completed in * (* waiting)');
  const events = [48, 110, 1130, 7].map((ms) => event(`Payment provider timeout after ${ms}ms`, { level: 'error' }));
  assert.equal(findPatterns(events).length, 1);
  assert.equal(groupErrors(events).length, 1);
});

test('an error logged with and without its stack is one group', () => {
  const stack = 'Error: Database connection refused\n    at connect (/srv/db.js:12:3)';
  const events = [
    event('Database connection refused', { level: 'error', raw: stack, fields: { stack } }),
    event('Database connection refused', { level: 'error' }),
    event('Database connection refused', { level: 'error' }),
  ];
  const groups = groupErrors(events);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 3);
  assert.equal(groups[0].location, '/srv/db.js:12');
});

test('an error group names its source only when every one of its events came from it', () => {
  const stack = 'Error: Database connection refused\n    at connect (/srv/db.js:12:3)';
  const error = (message: string, serverId: string, extra: Partial<LogEvent> = {}) =>
    event(message, { level: 'error', serverId, ...extra });
  // The first five came from worker: the source is read from all of them, not the five kept as samples.
  const mixed = [...Array.from({ length: 5 }, () => error('queue full', 'worker')), error('queue full', 'api')];
  assert.equal(groupErrors(mixed)[0].serverId, undefined);
  assert.equal(groupErrors([error('queue full', 'api'), error('queue full', 'api')])[0].serverId, 'api');
  // A plain occurrence joining the stack's group brings its source along.
  const joined = groupErrors([
    error('Database connection refused', 'api', { raw: stack, fields: { stack } }),
    error('Database connection refused', 'worker'),
  ]);
  assert.equal(joined.length, 1);
  assert.equal(joined[0].serverId, undefined);
  assert.equal(groupErrors([event('boom', { level: 'error' })])[0].serverId, undefined, 'no source, none named');
});

test('a few far-away timestamps do not stretch the time charts, and the real edges stay in', () => {
  nextId = 0;
  const events = Array.from({ length: 1000 }, (_, i) => event('steady', { at: i }));
  // Plain lines stamped on arrival, hours after the replayed logs.
  events.push(...Array.from({ length: 3 }, () => event('cache warmed', { timestampMs: start + 6 * 3600_000 })));
  const analysis = analyzeEvents(events);
  assert.equal(analysis.range.from, start);
  assert.equal(analysis.range.to, start + 999_000);
  assert.equal(analysis.summary!.outside, 3);
  assert.equal(
    analysis.rate.reduce((sum, item) => sum + item.count, 0),
    1000,
  );
  assert.equal(analysis.summary!.events, 1003, 'the outliers still count everywhere else');
});

test('the summary reports errors, sources and latency percentiles', () => {
  const events = Array.from({ length: 100 }, (_, i) =>
    event('GET /api done', {
      level: i < 5 ? 'error' : 'info',
      serverId: i % 2 ? 'api' : 'worker',
      fields: { durationMs: i + 1, status: i === 99 ? 503 : 200 },
    }),
  );
  const { summary, statusCodes } = analyzeEvents(events);
  assert.equal(summary!.errors, 6, 'error levels and 5xx statuses');
  assert.equal(summary!.sources, 2);
  assert.deepEqual(summary!.latency, { p50: 51, p95: 96, p99: 100, count: 100 });
  assert.deepEqual(statusCodes, [
    { code: '200', count: 99 },
    { code: '503', count: 1 },
  ]);
});

test('top values break results down by categorical fields, not by ids or prose', () => {
  const events = Array.from({ length: 200 }, (_, i) =>
    event('handled', {
      serverId: i % 4 ? 'api' : 'worker',
      server: i % 4 ? 'API' : 'Worker',
      fields: {
        service: i % 3 ? 'api' : 'billing',
        requestId: `req-${i}`,
        region: 'eu',
        path: `/items/${i % 2}`,
        note: 'x'.repeat(100),
        level: 'info',
      },
    }),
  );
  const facets = analyzeEvents(events).topValues!;
  assert.deepEqual(
    facets.map((facet) => facet.field),
    ['serverId', 'service', 'path'],
  );
  assert.deepEqual(facets[0].values[0], { value: 'api', label: 'API', count: 150 });
  assert.deepEqual(facets[1].values, [
    { value: 'api', count: 133 },
    { value: 'billing', count: 67 },
  ]);
});

test('patterns and error groups carry a search for their events and say when they are new', () => {
  nextId = 0;
  const events = [
    ...Array.from({ length: 50 }, (_, i) => event(`POST /api/orders/${i} completed in ${i}ms`, { at: i * 10 })),
    ...Array.from({ length: 5 }, (_, i) => event(`Cache miss for key user:${i}`, { level: 'error', at: 450 + i })),
  ];
  const patterns = findPatterns(events);
  const [completed, miss] = patterns;
  assert.equal(completed.query, 'message:"post" message:"completed in"');
  assert.equal(completed.isNew, false);
  assert.equal(miss.isNew, true);
  for (const pattern of patterns) {
    assert.equal(events.filter((item) => matchesQuery(item, pattern.query!)).length, pattern.count, pattern.key);
  }
  assert.equal(groupErrors(events)[0].isNew, true);
  assert.equal(templateQuery('<n> <id>'), undefined, 'nothing literal to search for');
});

test('a search for a group or pattern finds its logs when the message has runs of spaces', () => {
  nextId = 0;
  // An agent's tool call is its tool, command and outcome, two spaces apart.
  const events = Array.from({ length: 3 }, (_, i) =>
    event(`Bash  cat > /tmp/notes-${i}.md <<'EOF'  exit 1`, { level: 'error', at: i }),
  );
  const [group] = groupErrors(events);
  const [pattern] = findPatterns(events);
  assert.equal(group.query, String.raw`message:/bash\s+cat/i message:/eof'\s+exit/i`);
  for (const query of [group.query!, pattern.query!])
    assert.equal(events.filter((item) => matchesQuery(item, query)).length, 3, query);
  assert.equal(templateQuery('failed to fetch user <n>'), 'message:"failed to fetch user"');
  assert.equal(templateQuery('failed to fetch user <n>', true), String.raw`message:/failed\s+to\s+fetch\s+user/i`);
});

test('a spaced search keeps short words and word order, so it finds no other pattern', () => {
  nextId = 0;
  const listed = [event('Bash  ls  exit 0'), event('Bash  ls  exit 0')];
  const other = [event('Bash  echo hi  exit 0'), event('Bash  exit  ls 0')];
  const pattern = findPatterns([...listed, ...other]).find((item) => item.key === 'bash ls exit <n>')!;
  assert.equal(pattern.query, String.raw`message:/bash\s+ls\s+exit/i`);
  assert.deepEqual(
    [...listed, ...other].filter((item) => matchesQuery(item, pattern.query!)),
    listed,
  );
  // Five aligned words are one run, not four of five words.
  const [aligned] = findPatterns([event('INFO   worker   started   queue   orders')]);
  assert.equal(aligned.query, String.raw`message:/info\s+worker\s+started\s+queue\s+orders/i`);
  // A quote is written as its code, so the term does not open a quoted one.
  assert.equal(templateQuery('said "hi" (x)', true), String.raw`message:/said\s+\x22hi\x22\s+\(x/i`);
  assert.ok(matchesQuery(event('said\t"hi" (x)'), templateQuery('said "hi" (x)', true)!));
  // A run repeated is searched for once.
  assert.equal(templateQuery('retry <n> retry <n> upstream timeout'), 'message:"retry" message:"upstream timeout"');
});

test("a group's search finds its members whatever their spacing, and every message of a stack group", () => {
  nextId = 0;
  const members = [event('Bash cat x exit 1', { level: 'error' }), event('Bash  cat x  exit 1', { level: 'error' })];
  const [group] = groupErrors(members);
  assert.equal(group.count, 2);
  assert.equal(members.filter((item) => matchesQuery(item, group.query!)).length, 2, group.query);

  const at = (message: string) => {
    const stack = `TypeError: ${message}\n    at load (/srv/cart.js:40:7)`;
    return event(message, { level: 'error', raw: stack, fields: { stack } });
  };
  const thrown = [at('Cannot read properties of undefined'), at('cart.items is not iterable')];
  const [stacked] = groupErrors(thrown);
  assert.equal(stacked.count, 2);
  assert.equal(thrown.filter((item) => matchesQuery(item, stacked.query!)).length, 2, stacked.query);
});

test('limits choose how many patterns, error groups, and values are listed, and the totals count them all', () => {
  nextId = 0;
  const events = Array.from({ length: 300 }, (_, i) =>
    event(`step${'x'.repeat(i % 70)} finished`, {
      level: i % 2 ? 'info' : 'error',
      fields: { service: `svc-${i % 12}`, region: i % 2 ? 'eu' : 'us' },
    }),
  );
  const patterns = new Set(events.map((item) => normalizeMessage(String(item.message)))).size;
  const errors = new Set(events.filter((item) => item.level === 'error').map((item) => item.message)).size;
  // Without limits, as agents read it: the lists as before, and no counts beyond them.
  const plain = analyzeEvents(events);
  assert.equal(plain.patterns.length, 20);
  assert.equal(plain.errorGroups.length, errors);
  assert.equal(plain.topValues![0].values.length, 5);
  assert.equal(plain.totals, undefined);
  assert.equal(plain.topValues![0].distinct, undefined);
  const limited = analyzeEvents(events, { limits: { patterns: 40, errorGroups: 10, values: 8 } });
  assert.equal(limited.patterns.length, 40);
  assert.equal(limited.errorGroups.length, 10);
  assert.deepEqual(limited.totals, { patterns, errorGroups: errors, newErrorGroups: 0, operations: 0 });
  const service = limited.topValues!.find((facet) => facet.field === 'service')!;
  assert.equal(service.values.length, 8);
  assert.equal(service.distinct, 12);
  assert.deepEqual(
    limited.patterns.slice(0, 20).map((item) => item.key),
    plain.patterns.map((item) => item.key),
    'a longer list starts with the shorter one',
  );
});

test('topCounts matches sorting every value and taking the first ones', () => {
  const counts = new Map<string, number>();
  let seed = 7;
  for (let i = 0; i < 500; i++) {
    seed = (seed * 48271) % 2147483647;
    counts.set(`v${seed % 97}-${i % 13}`, (seed % 5) + 1);
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const limit of [0, 1, 5, 20, 1000]) assert.deepEqual(topCounts(counts, limit), sorted.slice(0, limit));
});
