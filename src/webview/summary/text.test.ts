import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'node:test';
import { aggregateEvents } from '../../core/query/aggregate';
import { matchesQuery, queryError } from '../../core/query/query';
import { parseStage, stageIndex } from '../../core/query/stage';
import type { LogEvent } from '../../core/types';
import { fuzz } from '../../test/fuzz';
import { queryError as panelQueryError } from '../../core/query/query-validation';
import { coverage, groupSearch, nothing, rangeText, summaryTable, unlisted, valueText } from './text';

const logs = (...fields: NonNullable<LogEvent['fields']>[]): LogEvent[] =>
  fields.map((values, id) => ({ id, level: 'info', message: 'served', timestampMs: 1000 + id, fields: values }));
const summarize = (events: LogEvent[], stage: string, limit?: number) =>
  aggregateEvents(events, parseStage(stage).stage!, { series: true, limit });

test('durations read in ms or s, other numbers as they are, and none as a dash', () => {
  const p95 = (field: string, value: number | null) => valueText(value, { fn: 'p95', field });
  assert.equal(p95('durationMs', 333), '333 ms');
  assert.equal(p95('durationMs', 2705.99), '2.71 s');
  assert.equal(p95('durationMs', 999.6), '1.00 s', 'a value that rounds to a second is one');
  assert.equal(p95('durationMs', 1.25), '1.25 ms');
  assert.equal(p95('durationMs', 1234567), '1,235 s');
  assert.equal(p95('db.query_ms', 12), '12 ms');
  for (const field of ['bytes', 'items', 'forms', 'params']) assert.equal(p95(field, 2048.126), '2,048.13', field);
  assert.equal(p95('ratio', 0.012345), '0.0123');
  assert.equal(p95('durationMs', null), '–');
  assert.equal(valueText(1200, { fn: 'count' }), '1,200');
  assert.equal(valueText(-1500, { fn: 'min', field: 'offsetMs' }), '-1.50 s');
});

test('the note says how many logs were counted and why others were not', () => {
  const some = logs({ s: 'a', ms: 1 }, { s: 'a' }, { s: 'b' });
  assert.equal(coverage(summarize(some, 'avg(ms) by s')), '1 log counted. 2 more match but have no ms.');
  assert.equal(coverage(summarize(some.slice(0, 2), 'avg(ms) by s')), '1 log counted. 1 more matches but has no ms.');
  assert.equal(
    coverage(summarize(logs({ a: 1, b: 1, c: 1 }, { a: 1, b: 1 }, { a: 1, c: 1 }, { b: 1, c: 1 }), 'sum(c) by a, b')),
    '1 log counted. 3 more match but have no a, b or c.',
  );
  const many = { ...summarize(some, 'count by s'), untracked: 12, totalGroups: 5000 };
  assert.equal(coverage(many), '3 logs counted. 12 more are in groups past the first 5,000, which are not counted.');
});

test('a summary with nothing to show says whether logs match at all', () => {
  assert.equal(nothing(summarize([], 'count by s')), 'No logs match this search.');
  assert.equal(nothing(summarize([], 'p95(ms)')), 'No logs match this search.');
  assert.equal(nothing(summarize([], 'count')), undefined, 'none is a count');
  assert.equal(nothing(summarize(logs({ s: 'a' }, { s: 'b' }), 'p95(ms)')), '2 logs match, but none has ms.');
  assert.equal(nothing(summarize(logs({ s: 'a' }), 'p95(ms) by s')), '1 log matches, but it has no ms.');
  assert.equal(
    nothing(summarize(logs({ s: 'a' }, { ms: 1 }), 'p95(ms) by s')),
    '2 logs match, but none has every field the summary needs.',
  );
  assert.equal(nothing(summarize(logs({ s: 'a' }), 'count by s')), undefined);
});

test('groups left out are counted, with their logs', () => {
  const events = logs({ s: 'a' }, { s: 'a' }, { s: 'b' }, { s: 'c' });
  assert.equal(unlisted(summarize(events, 'count by s')), undefined);
  assert.equal(unlisted(summarize(events, 'count by s', 2)), '2 of 3 groups. The other 1 holds 1 log.');
  assert.equal(unlisted(summarize(events, 'count by s', 1)), '1 of 3 groups. The other 2 hold 2 logs.');
  assert.match(unlisted({ ...summarize(events, 'count by s', 1), untracked: 4 })!, /^1 of at least 3 groups/);
});

test('the copied table has plain numbers, and the logs of each group once', () => {
  const events = logs({ s: 'a', ms: 1.5 }, { s: 'b', ms: 2000 });
  assert.deepEqual(summaryTable(summarize(events, 'max(ms) by s')), {
    head: ['s', 'max(ms)', 'Logs'],
    rows: [
      ['b', 2000, 1],
      ['a', 1.5, 1],
    ],
  });
  assert.deepEqual(summaryTable(summarize(events, 'count by s')).head, ['s', 'count']);
});

test('a time range shows seconds when short and the date when long, in the zone chosen', () => {
  const from = Date.parse('2026-12-22T12:00:00Z');
  assert.deepEqual(rangeText(from, from + 30 * 60000, 'utc'), ['12:00', '12:30']);
  assert.deepEqual(rangeText(from, from + 60000, 'utc'), ['12:00:00', '12:01:00']);
  assert.match(rangeText(from, from + 3 * 86400000, 'utc')[1], /Dec 25|25 Dec/);
  assert.deepEqual(rangeText(from, from + 30 * 60000, 'Asia/Kolkata'), ['17:30', '18:00']);
  assert.equal(rangeText(from, from + 30 * 60000, 'Not/AZone').length, 2, 'a zone Intl refuses is left out');
});

test('a group’s filters go before the summary, in every OR branch', () => {
  const result = summarize(logs({ s: 'pay', m: 'GET' }, { s: 'web', m: 'POST' }), 'count by s, m');
  assert.equal(
    groupSearch('level:info | count by s, m', result, result.groups[0]).query,
    'level:info s:"pay" m:"GET" | count by s, m',
  );
  assert.equal(
    groupSearch('a OR b | count by s, m', result, result.groups[1]).query,
    'a s:"web" m:"POST" OR b s:"web" m:"POST" | count by s, m',
  );
});

test('a value found inside another group’s, or that may be, is matched whole', () => {
  const similar = summarize(logs({ s: 'pay' }, { s: 'payments' }, { s: 'web' }), 'count by s');
  const query = (value: string, result = similar) =>
    groupSearch(
      '| count by s',
      result,
      result.groups.find((group) => group.values[0] === value)!,
    ).query;
  assert.equal(query('pay'), 's:/^pay$/ | count by s');
  assert.equal(query('web'), 's:"web" | count by s');
  const cut = summarize(logs({ s: 'a' }, { s: 'b' }), 'count by s', 1);
  assert.equal(query('a', cut), 's:/^a$/ | count by s', 'an unlisted group may hold it');
});

test('a group that a search cannot name says so', () => {
  const reason = (field: string, value: string) => {
    const result = summarize(logs({ [field]: value }), `count by "${field}"`);
    return groupSearch(`${'y'.repeat(60)} | count by "${field}"`, result, result.groups[0]).reason;
  };
  assert.match(reason('a b', 'x')!, /cannot filter on the field "a b"/);
  assert.match(reason('last', 'x')!, /cannot filter/);
  assert.match(reason('s', 'x'.repeat(300))!, /256-character/);
  assert.equal(reason('s', 'x'), undefined);
});

test('choosing a group finds exactly the logs it counted, whatever its values hold', async () => {
  const value = fc.oneof(
    fc.constantFrom(
      '',
      ' ',
      'a',
      'A',
      'ab',
      'a b',
      '/x/',
      '^a$',
      'a|b',
      '| count',
      'say "a"',
      '[a]',
      'a\\',
      'a\nb',
      '\u2003',
      'é',
      '*',
      '>5',
      '200',
      '2000',
    ),
    fc.string({ maxLength: 12 }),
    fc.integer({ min: 0, max: 30 }),
  );
  const fields = fc.record(
    { s: value, m: value, ms: fc.oneof(fc.integer(), fc.constant('none')) },
    { requiredKeys: [] },
  );
  await fc.assert(
    fc.property(
      fc.array(fields, { minLength: 1, maxLength: 12 }),
      fc.constantFrom('count by s', 'count by s, m', 'p95(ms) by s', 'sum(ms) by m'),
      fc.constantFrom(1, 50),
      (values, stage, limit) => {
        const events = logs(...(values as NonNullable<LogEvent['fields']>[]));
        const result = summarize(events, stage, limit);
        for (const group of result.groups) {
          const { query } = groupSearch(`| ${stage}`, result, group);
          if (query === undefined) continue;
          assert.equal(queryError(query), undefined, query);
          assert.equal(panelQueryError(query), undefined, query);
          assert.ok(stageIndex(query) > 0, query);
          const found = events.filter((event) => matchesQuery(event, query));
          // `exists:` finds a field whose value is not a number too, which the group did not count.
          const counted = stage.includes('(') ? found.filter((event) => typeof event.fields!.ms === 'number') : found;
          assert.equal(counted.length, group.events, `${query} for ${JSON.stringify(group.values)}`);
        }
      },
    ),
    fuzz(500),
  );
});
