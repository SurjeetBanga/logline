import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasChangedScope, withChangedScope } from './changed-query';
import { termGroups } from './pushdown';
import { matchesQuery, parseQuery, queryError } from './query';
import { queryTokens } from './query-tokens';
import { queryError as panelQueryError } from './query-validation';
import { rowFilter } from './remote-query';
import { filterText, isStageToken, parseStage, stageError, stageIndex, stageText } from './stage';

test('a search ends in a summary only after a | of its own that a stage follows', () => {
  for (const [query, filter] of [
    ['level:error | count by route', 'level:error'],
    ['| count', ''],
    ['a OR b | p95(durationMs) by service, method', 'a OR b'],
    ['level:error | COUNT BY route', 'level:error'],
    ['a | b | count', 'a | b'],
    ['"x | count" | count', '"x | count"'],
    // Read as stages so that they can be answered with what is wrong.
    ['a | median(durationMs)', 'a'],
    ['a | p95', 'a'],
    ['a | sum by service', 'a'],
    ['a | count | sum(bytes)', 'a'],
  ]) {
    assert.ok(stageIndex(query) >= 0, query);
    assert.equal(filterText(query), filter, query);
  }
});

test('any other | is searched for, as before', () => {
  for (const query of [
    '|',
    'a | b',
    'a|count',
    'a |count',
    'a| count',
    '"a | count by b"',
    'a "|" count',
    'message:"a | count"',
    'x:[1 | count]',
    'id | count | total',
    'a | count of rows',
    'a | counted',
    'a | count:5',
    'a | maximum by hand',
    'error | sorted by date',
    'a | render(x) failed',
    'a | b OR c',
    'a | "count"',
    'a | -count',
    '| 5 rows',
  ]) {
    assert.equal(stageIndex(query), -1, query);
    assert.equal(filterText(query), query);
    assert.equal(stageError(query), undefined, query);
    assert.ok(!queryTokens(query).some(isStageToken), query);
  }
  const table = { id: 1, level: 'info', message: 'id | count | total' };
  assert.equal(matchesQuery(table, 'id | count | total'), true);
  assert.equal(matchesQuery({ ...table, message: 'id count total' }, 'id | count | total'), false, 'the | is a term');
});

test('a stage names a function, its field, and up to three fields to group by', () => {
  const stage = (text: string) => parseStage(text).stage;
  assert.deepEqual(stage('| count'), { fn: 'count', by: [] });
  assert.deepEqual(stage('count()'), { fn: 'count', by: [] });
  assert.deepEqual(stage('| count by route'), { fn: 'count', by: ['route'] });
  assert.deepEqual(stage('|  P95( durationMs )  By service ,method,  @http.route '), {
    fn: 'p95',
    field: 'durationMs',
    by: ['service', 'method', 'http.route'],
  });
  assert.deepEqual(stage('max("response size") by "a, b", http-status'), {
    fn: 'max',
    field: 'response size',
    by: ['a, b', 'http-status'],
  });
  assert.deepEqual(stage('count by a, a, b, c')?.by, ['a', 'b', 'c'], 'a field named twice is one');
  assert.deepEqual(stage('count by constructor, __proto__')?.by, ['constructor', '__proto__']);
  for (const text of ['count', 'p95(durationMs) by service, method', 'max("response size") by "a, b", http-status'])
    assert.equal(stageText(stage(text)!), text);
});

test('a malformed stage says what is wrong, on the host and in the panel alike', () => {
  for (const [stage, message] of [
    ['median(durationMs)', /^Unknown function "median"\. Use count, sum, .* or p99\.$/],
    ['p95', /^p95 needs a field, such as p95\(durationMs\)\.$/],
    ['p95()', /needs a field/],
    ['sum by service', /^sum needs a field/],
    ['count(route)', /^count takes no field.*search exists:route \| count\.$/],
    ['avg(a, b)', /^avg takes one field/],
    ['p95(durationMs', /^Close the parenthesis after p95\.$/],
    ['p95(5xx)', /double quotes/],
    ['count by', /^Name the field to group by/],
    ['count by a,', /^Name the field to group by/],
    ['count by a, b, c, d', /^Group by at most 3 fields\.$/],
    ['count by a b', /^Separate the fields after by with commas/],
    ['count by a level:error', /filters before the \|/],
    ['p95(durationMs) desc', /^After p95\(durationMs\), only by/],
    ['count by a | sum(b)', /only one summary/],
    ['count | sum(b)', /only one summary/],
  ] as const) {
    const query = `level:error | ${stage}`;
    assert.match(queryError(query) ?? '', message, stage);
    assert.equal(panelQueryError(query), queryError(query), stage);
    assert.equal(parseQuery(query).length, 1, 'its filters still read');
  }
  assert.match(parseStage('').error ?? '', /^Start the summary with count/);
  assert.match(queryError('/(?<=a)b/ | median(x)') ?? '', /regular expression/, 'the filters are checked first');
});

test('a stage is one last token, and no filter', () => {
  assert.deepEqual(queryTokens('level:error  a OR b |  count by  x, y '), [
    'level:error',
    'a',
    'OR',
    'b',
    '|  count by  x, y',
  ]);
  assert.deepEqual(parseQuery('| count by level'), []);
  const event = { id: 1, level: 'error', message: 'failed' };
  assert.equal(matchesQuery(event, 'level:error | count by route'), true);
  assert.equal(matchesQuery(event, 'level:info | count by route'), false);
});

test('a connection searches for the filters alone', () => {
  assert.deepEqual(
    termGroups('level:error OR service:api | count by route').map((group) => group.map((term) => term.text)),
    [['level:error'], ['service:api']],
  );
  assert.deepEqual(termGroups('| count'), []);
  assert.equal(rowFilter('| count'), undefined, 'every row is kept');
  assert.equal(rowFilter('timeout | count')?.flat().length, 1);
});

test('changed:true is added to the filters and taken from them, before the stage', () => {
  assert.equal(withChangedScope(' a OR b | count by route', true), 'a changed:true OR b changed:true | count by route');
  assert.equal(withChangedScope('a changed:true | count', false), 'a | count');
  assert.equal(withChangedScope('| count', true), 'changed:true | count');
  assert.equal(withChangedScope('changed:true | count', false), '| count');
  assert.equal(withChangedScope('a | b', true), 'a | b changed:true');
  assert.equal(hasChangedScope('changed:true | count'), true);
  assert.equal(hasChangedScope('| count'), false);
});
