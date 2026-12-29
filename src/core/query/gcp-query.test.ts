import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'node:test';
import { benign, fuzz, nastyTerm, rawSearch, termShapes, withoutStrings } from '../../test/fuzz';
import { gcpFilter, gcpQuery } from './gcp-query';

test('fields of a JSON payload and of the entry match any part of a value without case', () => {
  const cases: [string, string][] = [
    ['', ''],
    ['orderId:A-17', 'jsonPayload.orderId=~"(?i)A-17"'],
    ['route:/orders*', 'jsonPayload.route=~"(?i)^/orders.*$"'],
    ['user_id:42', '(jsonPayload.user_id=~"(?i)42" OR jsonPayload.user_id=42)'],
    ['resource.type:cloud_run', 'resource.type=~"(?i)cloud_run"'],
    ['labels.k8s-pod:x', '"labels.k8s-pod:x"'],
    ['service:checkout', '(resource.labels.service_name=~"(?i)checkout" OR jsonPayload.service=~"(?i)checkout")'],
    [
      'status:5xx',
      '((jsonPayload.status>=500 AND jsonPayload.status<=599) OR (httpRequest.status>=500 AND httpRequest.status<=599) OR (jsonPayload.statusCode>=500 AND jsonPayload.statusCode<=599) OR (jsonPayload.status_code>=500 AND jsonPayload.status_code<=599))',
    ],
    ['level:error', '(severity=ERROR OR jsonPayload.level=~"(?i)error")'],
    ['level:fatal', '(severity>=CRITICAL OR jsonPayload.level=~"(?i)fatal")'],
    ['exists:userId', 'jsonPayload.userId:*'],
    ['-env:dev', 'NOT (jsonPayload.env=~"(?i)dev")'],
    ['path:/pay\\d+/', 'jsonPayload.path=~"pay\\\\d+"'],
  ];
  for (const [input, filter] of cases) assert.equal(gcpQuery(input).filter, filter, input);
  // A dash is not part of a field name to Logline, so `labels.k8s-pod:x` is free text.
  assert.equal(gcpQuery('labels.k8s-pod:x').pushed.length, 1);
});

test('words are searched as Cloud Logging searches them, and OR is parenthesized since it binds tighter than AND', () => {
  assert.equal(gcpQuery('payment "card declined"').filter, '"payment" AND "card declined"');
  assert.equal(
    gcpQuery('level:error env:prod OR timeout').filter,
    '(((severity=ERROR OR jsonPayload.level=~"(?i)error") AND jsonPayload.env=~"(?i)prod") OR "timeout")',
  );
  const left = gcpQuery('env:prod /time.?out/ changed:true last:15m');
  assert.equal(left.filter, 'jsonPayload.env=~"(?i)prod"');
  assert.deepEqual(left.local, ['/time.?out/', 'changed:true', 'last:15m']);
  assert.equal(
    gcpQuery('service:checkout', 'resource.labels.function_name').filter,
    '(resource.labels.function_name=~"(?i)checkout" OR jsonPayload.service=~"(?i)checkout")',
  );
});

test('a query sent is the connection’s filter, the range, and the search, each in parentheses', () => {
  assert.equal(
    gcpFilter({
      base: 'resource.type="cloud_run_revision" OR resource.type="k8s_container"',
      fromMs: 0,
      toMs: 60000,
      query: 'severity>=ERROR',
    }),
    '(resource.type="cloud_run_revision" OR resource.type="k8s_container") AND timestamp>="1970-01-01T00:00:00.000Z" AND timestamp<="1970-01-01T00:01:00.000Z" AND (severity>=ERROR)',
  );
  assert.equal(
    gcpFilter({ fromMs: 0, toMs: 0, query: '' }),
    'timestamp>="1970-01-01T00:00:00.000Z" AND timestamp<="1970-01-01T00:00:00.000Z"',
  );
});

// A term typed with quotes, backslashes, and operator characters stays inside one string literal, and the
// regular expression in it (RE2 syntax, which is plain here) matches the typed text and nothing else. FUZZ_RUNS and FUZZ_SEED search further.
/** The strings in a query, decoded: the query language reads them as JSON. */
function stringsIn(query: string): string[] {
  return (query.match(/"(?:\\.|[^"\\])*"/gs) ?? []).map((literal) => JSON.parse(literal) as string);
}

test('Cloud Logging: a quoted term with operator characters keeps the structure of a plain word', async () => {
  await fc.assert(
    fc.property(nastyTerm, fc.constantFrom(...termShapes), (term, shape) => {
      const actual = gcpQuery(shape(JSON.stringify(term)));
      const expected = gcpQuery(shape(JSON.stringify(benign(term))));
      assert.equal(withoutStrings(actual.filter), withoutStrings(expected.filter), actual.filter);
    }),
    fuzz(1500),
  );
});

test('Cloud Logging: free text is the typed text as one string, and an expression matches the typed value', async () => {
  await fc.assert(
    fc.property(nastyTerm, (term) => {
      assert.deepEqual(stringsIn(gcpQuery(JSON.stringify(term)).filter), [term]);
      const patterns = stringsIn(gcpQuery(`user:${JSON.stringify(term)}`).filter).filter((text) =>
        text.startsWith('(?i)'),
      );
      assert.ok(patterns.length);
      for (const pattern of patterns) {
        const expression = new RegExp(pattern.slice(4), 'su');
        assert.ok(expression.test(term.includes('*') ? term.replaceAll('*', 'any') : term), pattern);
        if (!term.includes('*')) assert.ok(!expression.test(term.slice(0, -1)), pattern);
      }
    }),
    fuzz(500),
  );
});

test('Cloud Logging: any search text gives a filter whose strings are all closed', async () => {
  await fc.assert(
    fc.property(rawSearch, (input) => {
      assert.ok(!withoutStrings(gcpQuery(input).filter).replaceAll('""', '').includes('"'), input);
    }),
    fuzz(1000),
  );
});
