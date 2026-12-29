import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'node:test';
import { benign, fuzz, nastyTerm, rawSearch, shapeOf, termShapes } from '../../test/fuzz';
import type { ColumnInfo, LogTableMapping } from '../connections/connections';
import { buildMongoLogQuery, checkMongoQuery, filterText } from './mongo-query';

const mapping: LogTableMapping = { table: 'logs', timestamp: 'ts', level: 'level', message: 'msg', service: 'svc' };
const fields: ColumnInfo[] = [
  { name: '_id', type: 'objectId' },
  { name: 'ts', type: 'date' },
  { name: 'level', type: 'string' },
  { name: 'msg', type: 'string' },
  { name: 'svc', type: 'string' },
  { name: 'http.status', type: 'number' },
  { name: 'status', type: 'int' },
  { name: 'user.email', type: 'string' },
];
/** The filter for a field whose text contains a pattern, whatever type each document stores it as. */
const text = (name: string, regex: string) => ({
  $or: [
    { [name]: { $regex: regex, $options: 'i' } },
    {
      $expr: {
        $regexMatch: {
          input: { $convert: { input: `$${name}`, to: 'string', onError: '', onNull: '' } },
          regex,
          options: 'i',
        },
      },
    },
  ],
});
const build = (query: string) =>
  buildMongoLogQuery({ mapping, fields, query, now: Date.parse('2026-10-24T12:00:00Z') });

test('field terms become case-insensitive matches on their mapped or nested field, with values escaped', () => {
  assert.deepEqual(build('level:error service:check.out').filter, {
    $and: [text('level', 'error'), text('svc', 'check\\.out')],
  });
  assert.deepEqual(build('http.status:>=500').filter, { 'http.status': { $gte: 500 } });
  assert.deepEqual(build('status:5xx').filter, { status: { $gte: 500, $lte: 599 } });
  assert.deepEqual(build('level:fatal').filter, text('level', 'fatal|critical'));
  assert.deepEqual(build('exists:user.email').filter, { 'user.email': { $exists: true } });
  assert.deepEqual(build('-level:debug').filter, { $nor: [text('level', 'debug')] });
  // A * is a wildcard.
  assert.deepEqual(build('service:check*out').filter, text('svc', 'check.*out'));
});

test('free text and what else a filter cannot promise are applied by Logline; OR becomes $or', () => {
  const free = build('timeout');
  assert.deepEqual([free.filter, free.pushed, free.local], [{}, [], ['timeout']]);
  assert.deepEqual(build('level:error OR level:fatal').filter, {
    $or: [text('level', 'error'), text('level', 'fatal|critical')],
  });
  const local = build('level:error message:/time.?out/ -timeout nosuchfield:x');
  assert.deepEqual(local.pushed, ['level:error']);
  assert.deepEqual(local.local, ['message:/time.?out/', '-timeout', 'nosuchfield:x']);
  const unnarrowed = build('level:error OR message:/x/');
  assert.deepEqual(unnarrowed.filter, {}, 'an OR branch a filter cannot narrow fetches everything in the range');
  assert.deepEqual(unnarrowed.pushed, []);
});

test('time terms narrow the range the connector filters on', () => {
  assert.deepEqual(build('last:15m level:error').fromMs, Date.parse('2026-10-24T11:45:00Z'));
  const range = build('timestamp:[2026-10-24T10:00:00Z TO 2026-10-24T11:00:00Z]');
  assert.deepEqual(
    [range.fromMs, range.toMs],
    [Date.parse('2026-10-24T10:00:00Z'), Date.parse('2026-10-24T11:00:00Z')],
  );
  assert.deepEqual(range.filter, {});
});

test('a typed query is a filter or a pipeline that only reads', () => {
  assert.deepEqual(checkMongoQuery({ level: 'error' }), { kind: 'filter', filter: { level: 'error' } });
  assert.equal((checkMongoQuery([{ $match: {} }, { $group: { _id: '$svc' } }]) as { kind: string }).kind, 'pipeline');
  for (const [query, error] of [
    [[{ $match: {} }, { $out: 'copy' }], /\$out is not allowed/],
    [[{ $merge: { into: 'x' } }], /\$merge is not allowed/],
    [{ $where: 'this.a > 1' }, /\$where is not allowed/],
    [[{ $group: { _id: null, n: { $accumulator: {} } } }], /\$accumulator is not allowed/],
    [[{ $match: {}, $limit: 1 }], /one operator/],
    [[{ $currentOp: {} }], /\$currentOp is not allowed in a pipeline/],
    [[], /Enter a filter/],
    [
      [{ $match: Array.from({ length: 70 }).reduce<object>((inner) => ({ $and: [inner] }), { $where: 'x' }) }],
      /nested too deeply/,
    ],
    ['text', /Enter a filter/],
  ] as const)
    assert.match((checkMongoQuery(query) as { error: string }).error, error);
});

test('a filter reads like the shell, with dates as ISODate', () => {
  assert.equal(
    filterText({ ts: { $gte: new Date('2026-10-24T11:00:00Z') }, level: { $regex: 'error' } }),
    '{"ts":{"$gte":ISODate("2026-10-24T11:00:00.000Z")},"level":{"$regex":"error"}}',
  );
});

// A term typed with quotes, backslashes, and operator characters stays one value: the filter's structure is
// that of a plain word in the same place, and its expression matches the typed text. FUZZ_RUNS and FUZZ_SEED
// search further.
const filterFor = (query: string) => buildMongoLogQuery({ mapping, fields, query }).filter;

test('Mongo: a quoted term with operator characters keeps the structure of a plain word', async () => {
  await fc.assert(
    fc.property(nastyTerm, fc.constantFrom(...termShapes), (term, shape) => {
      assert.deepEqual(
        shapeOf(filterFor(shape(JSON.stringify(term)))),
        shapeOf(filterFor(shape(JSON.stringify(benign(term))))),
        shape(JSON.stringify(term)),
      );
    }),
    fuzz(1000),
  );
});

test('Mongo: the regular expression made from a typed value matches the value and not a shorter text', async () => {
  await fc.assert(
    fc.property(nastyTerm, (term) => {
      const found = [
        ...JSON.stringify(filterFor(`msg:${JSON.stringify(term)}`)).matchAll(/"\$?regex":("(?:\\.|[^"\\])*")/g),
      ];
      assert.ok(found.length);
      for (const [, encoded] of found) {
        const expression = new RegExp(JSON.parse(encoded) as string, 'isu');
        assert.ok(expression.test(`before ${term.replaceAll('*', 'any')} after`), encoded);
        if (!term.includes('*')) assert.ok(!expression.test(term.slice(0, -1)), encoded);
      }
    }),
    fuzz(500),
  );
});

test('Mongo: any search text gives a filter that is plain JSON with no operator the person typed', async () => {
  await fc.assert(
    fc.property(rawSearch, (input) => {
      const filter = filterFor(input);
      assert.deepEqual(JSON.parse(JSON.stringify(filter)), filter);
      assert.doesNotMatch(JSON.stringify(filter), /\$(?:where|function|accumulator|out|merge)/);
    }),
    fuzz(1000),
  );
});
