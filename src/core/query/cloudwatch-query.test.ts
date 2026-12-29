import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'node:test';
import { benign, fuzz, nastyTerm, rawSearch, termShapes, withoutStrings } from '../../test/fuzz';
import { cloudwatchQuery } from './cloudwatch-query';

test('field terms become a JSON filter pattern, matched whole and with case as CloudWatch does', () => {
  const cases: [string, string][] = [
    ['', ''],
    ['orderId:A-17', '{ $.orderId = "A-17" }'],
    ['env:Prod', '{ $.env = "Prod" }'],
    // A `*` stays CloudWatch's wildcard.
    ['route:/orders*', '{ $.route = "/orders*" }'],
    // A number may be written as one or as text.
    ['user_id:42', '{ ($.user_id = 42 || $.user_id = "42") }'],
    ['durationMs:>200', '{ ($.durationMs > 200 || $.duration > 200 || $.duration_ms > 200 || $.responseTime > 200) }'],
    ['traceId:abc', '{ ($.traceId = "abc" || $.trace_id = "abc" || $.trace.id = "abc") }'],
    ['http.route:/pay', '{ $.http.route = "/pay" }'],
  ];
  for (const [input, pattern] of cases) assert.equal(cloudwatchQuery(input).pattern, pattern, input);
  const level = cloudwatchQuery('level:error').pattern;
  assert.match(
    level,
    /^\{ \(\$\.level = "error" \|\| \$\.level = "ERROR" \|\| \$\.level = "Error" \|\| \$\.level = 50 \|\| \$\.severity = "error"/,
  );
  const status = cloudwatchQuery('status:5xx').pattern;
  assert.match(status, /^\{ \(\(\$\.status >= 500 && \$\.status <= 599\) \|\| /);
});

test('words become a text pattern when the search has no fields, and are left to Logline when it has', () => {
  assert.deepEqual(cloudwatchQuery('payment "timed out" -healthcheck'), {
    pattern: '"payment" "timed out" -"healthcheck"',
    pushed: ['payment', '"timed out"', '-healthcheck'],
    local: [],
  });
  assert.deepEqual(cloudwatchQuery('timeout env:prod'), {
    pattern: '{ $.env = "prod" }',
    pushed: ['env:prod'],
    local: ['timeout'],
  });
  // A word keeps its case: CloudWatch compares with it.
  assert.equal(cloudwatchQuery('Timeout').pattern, '"Timeout"');
  // Only exclusions are not a pattern CloudWatch takes.
  assert.deepEqual(cloudwatchQuery('-healthcheck'), { pattern: '', pushed: [], local: ['-healthcheck'] });
});

test('OR becomes || in a JSON pattern and ? in a text pattern, or is left to Logline', () => {
  assert.equal(
    cloudwatchQuery('env:prod orderId:1 OR env:dev').pattern,
    '{ ($.env = "prod" && ($.orderId = 1 || $.orderId = "1")) || $.env = "dev" }',
  );
  assert.equal(cloudwatchQuery('timeout OR refused').pattern, '?"timeout" ?"refused"');
  // A text pattern cannot say OR of several words; a branch with no field cannot be a JSON pattern.
  for (const input of ['payment timeout OR refused', 'env:prod OR timeout']) {
    const result = cloudwatchQuery(input);
    assert.equal(result.pattern, '', input);
    assert.deepEqual(result.pushed, [], input);
  }
});

test('a service chooses log groups, and what CloudWatch cannot say is applied by Logline', () => {
  assert.deepEqual(cloudwatchQuery('service:checkout level:error').services, ['checkout']);
  assert.equal(cloudwatchQuery('service:checkout').pattern, '');
  assert.deepEqual(cloudwatchQuery('service:checkout').pushed, ['service:checkout']);
  // In an OR, a service would choose groups for every branch: Logline applies it.
  assert.equal(cloudwatchQuery('service:checkout OR service:api').services, undefined);
  const local = cloudwatchQuery('env:prod -env:dev /time.?out/ changed:true last:15m exists:userId');
  assert.equal(local.pattern, '{ $.env = "prod" }');
  assert.deepEqual(local.local, ['-env:dev', '/time.?out/', 'changed:true', 'last:15m', 'exists:userId']);
});

// A term typed with quotes, backslashes, and operator characters stays one string literal: the pattern's
// structure is that of a plain word in the same place. FUZZ_RUNS and FUZZ_SEED search further.
test('CloudWatch: a quoted term with operator characters keeps the structure of a plain word', async () => {
  await fc.assert(
    fc.property(nastyTerm, fc.constantFrom(...termShapes), (term, shape) => {
      const actual = cloudwatchQuery(shape(JSON.stringify(term)));
      const expected = cloudwatchQuery(shape(JSON.stringify(benign(term))));
      assert.equal(withoutStrings(actual.pattern), withoutStrings(expected.pattern), actual.pattern);
      assert.equal(actual.services?.length, expected.services?.length);
    }),
    fuzz(1500),
  );
});

test('CloudWatch: the typed text is the string in the pattern, whole', async () => {
  await fc.assert(
    fc.property(nastyTerm, (term) => {
      assert.equal(cloudwatchQuery(JSON.stringify(term)).pattern, JSON.stringify(term));
      assert.equal(cloudwatchQuery(`-${JSON.stringify(term)}`).pattern, '');
      assert.match(
        cloudwatchQuery(`user:${JSON.stringify(term)}`).pattern,
        new RegExp(`\\$\\.user = ${escapeRegex(JSON.stringify(term))}`),
      );
    }),
    fuzz(500),
  );
});

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('CloudWatch: any search text gives a pattern whose strings are all closed', async () => {
  await fc.assert(
    fc.property(rawSearch, (input) => {
      assert.ok(!withoutStrings(cloudwatchQuery(input).pattern).replaceAll('""', '').includes('"'), input);
    }),
    fuzz(1000),
  );
});
