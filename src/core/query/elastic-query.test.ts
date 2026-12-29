import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'node:test';
import { benign, fuzz, nastyTerm, rawSearch, shapeOf, termShapes } from '../../test/fuzz';
import type { ColumnInfo, LogTableMapping } from '../connections/connections';
import { buildElasticQuery, serviceField } from './elastic-query';

const mapping: LogTableMapping = {
  table: 'logs-*',
  timestamp: '@timestamp',
  level: 'log.level',
  message: 'message',
  service: 'service.name',
  traceId: 'trace.id',
};
const fields: ColumnInfo[] = [
  { name: '@timestamp', type: 'date' },
  { name: 'log.level', type: 'keyword' },
  { name: 'message', type: 'text' },
  { name: 'message.keyword', type: 'keyword' },
  { name: 'service.name', type: 'keyword' },
  { name: 'trace.id', type: 'keyword' },
  { name: 'http.response.status_code', type: 'long' },
  { name: 'durationMs', type: 'float' },
  { name: 'user.ok', type: 'boolean' },
  { name: 'client.ip', type: 'ip' },
  { name: 'note', type: 'text' },
];
const build = (query: string) => buildElasticQuery({ mapping, fields, query });
const filter = (query: string) => (build(query).query as { bool: { filter: unknown[] } }).bool.filter;

test('fields are matched by their type: keywords anywhere without case, text by its words, numbers as numbers', () => {
  assert.deepEqual(filter('service:check*'), [
    { wildcard: { 'service.name': { value: 'check*', case_insensitive: true } } },
  ]);
  assert.deepEqual(filter('level:error'), [
    { wildcard: { 'log.level': { value: '*error*', case_insensitive: true } } },
  ]);
  // A text field with a keyword beside it matches any part of the value, or its words.
  assert.deepEqual(filter('message:declined'), [
    {
      bool: {
        should: [
          { wildcard: { 'message.keyword': { value: '*declined*', case_insensitive: true } } },
          { match_phrase: { message: 'declined' } },
        ],
        minimum_should_match: 1,
      },
    },
  ]);
  assert.deepEqual(filter('note:"card declined"'), [{ match_phrase: { note: 'card declined' } }]);
  assert.deepEqual(filter('status:5xx'), [{ range: { 'http.response.status_code': { gte: 500, lte: 599 } } }]);
  assert.deepEqual(filter('durationMs:>200'), [{ range: { durationMs: { gt: 200 } } }]);
  assert.deepEqual(filter('user.ok:true client.ip:10.0.0.1'), [
    { term: { 'user.ok': true } },
    { term: { 'client.ip': '10.0.0.1' } },
  ]);
  assert.deepEqual(filter('-service:api'), [
    { bool: { must_not: [{ wildcard: { 'service.name': { value: '*api*', case_insensitive: true } } }] } },
  ]);
  assert.deepEqual(filter('exists:trace'), [{ exists: { field: 'trace.id' } }]);
});

test('words are searched in text and keyword fields, OR becomes should, and the range filters the time field', () => {
  const words = filter('timeout') as { simple_query_string: { query: string; fields: string[] } }[];
  assert.equal(words[0].simple_query_string.query, '"timeout"');
  assert.deepEqual(words[0].simple_query_string.fields, ['log.level', 'message', 'service.name', 'trace.id', 'note']);
  const or = buildElasticQuery({ mapping, fields, query: 'level:error OR status:5xx', fromMs: 1, toMs: 2 });
  assert.deepEqual(or.query, {
    bool: {
      filter: [
        { range: { '@timestamp': { gte: 1, lte: 2, format: 'epoch_millis' } } },
        {
          bool: {
            should: [
              { wildcard: { 'log.level': { value: '*error*', case_insensitive: true } } },
              { range: { 'http.response.status_code': { gte: 500, lte: 599 } } },
            ],
            minimum_should_match: 1,
          },
        },
      ],
    },
  });
});

test('what a query cannot say is left to Logline, and Lucene is sent as typed', () => {
  const left = build('level:error missing.field:x durationMs:abc /time.?out/ changed:true');
  assert.deepEqual(left.pushed, ['level:error']);
  assert.deepEqual(left.local, ['missing.field:x', 'durationMs:abc', '/time.?out/', 'changed:true']);
  // A branch nothing narrows leaves the whole OR to Logline.
  assert.deepEqual(build('level:error OR missing.field:x').pushed, []);
  assert.deepEqual(
    buildElasticQuery({ mapping, fields, query: 'ignored', native: 'service.name:api AND NOT log.level:debug' }).query,
    {
      bool: { filter: [{ query_string: { query: 'service.name:api AND NOT log.level:debug', lenient: true } }] },
    },
  );
  assert.equal(serviceField(mapping, fields), 'service.name');
  assert.equal(serviceField({ ...mapping, service: 'message' }, fields), 'message.keyword');
});

// A term typed with quotes, backslashes, and operator characters stays one value: the request's structure is
// that of a plain word in the same place. FUZZ_RUNS and FUZZ_SEED search further.
test('Elasticsearch: a quoted term with operator characters keeps the structure of a plain word', async () => {
  await fc.assert(
    fc.property(nastyTerm, fc.constantFrom(...termShapes), (term, shape) => {
      const actual = build(shape(JSON.stringify(term)));
      const expected = build(shape(JSON.stringify(benign(term))));
      assert.deepEqual(shapeOf(actual.query), shapeOf(expected.query), shape(JSON.stringify(term)));
      assert.deepEqual(actual.pushed.length, expected.pushed.length);
    }),
    fuzz(1000),
  );
});

/** What a wildcard pattern matches: its characters, and how many `*` stand for any text. */
function readWildcard(pattern: string): { literal: string; stars: number; unescapedMark: boolean } {
  let literal = '';
  let stars = 0;
  let unescapedMark = false;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '\\') literal += pattern[++i] ?? '';
    else if (pattern[i] === '*') stars++;
    else if (pattern[i] === '?') unescapedMark = true;
    else literal += pattern[i];
  }
  return { literal, stars, unescapedMark };
}

test('Elasticsearch: a typed value is a wildcard pattern whose only wildcards are its own `*`', async () => {
  await fc.assert(
    fc.property(nastyTerm, (term) => {
      const clauses = JSON.stringify(build(`service:${JSON.stringify(term)}`).query).match(
        /"wildcard":\{"[^"]+":\{"value":("(?:\\.|[^"\\])*")/g,
      );
      assert.ok(clauses?.length);
      for (const clause of clauses) {
        const pattern = JSON.parse(clause.slice(clause.indexOf('"value":') + 8)) as string;
        const { literal, stars, unescapedMark } = readWildcard(pattern);
        const own = term.split('*').length - 1;
        assert.equal(unescapedMark, false, 'a typed ? is a question mark, not a wildcard');
        assert.equal(literal, term.replaceAll('*', ''));
        assert.equal(stars, own + (own ? 0 : 2), 'only the typed * and the ends of a part-of-value search');
      }
    }),
    fuzz(500),
  );
});

test('Elasticsearch: free text is sent as one quoted phrase', async () => {
  await fc.assert(
    fc.property(nastyTerm, (term) => {
      const request = JSON.stringify(build(JSON.stringify(term)).query);
      const sent = /"simple_query_string":\{"query":("(?:\\.|[^"\\])*")/.exec(request);
      assert.ok(sent, request);
      // The phrase in the request is a JSON string whose content is itself a JSON string of the term.
      assert.equal(JSON.parse(JSON.parse(sent[1]) as string), term);
    }),
    fuzz(500),
  );
});

test('Elasticsearch: any search text gives a query that is plain JSON', async () => {
  await fc.assert(
    fc.property(rawSearch, (input) => {
      const { query } = build(input);
      assert.deepEqual(JSON.parse(JSON.stringify(query)), query);
    }),
    fuzz(1000),
  );
});
