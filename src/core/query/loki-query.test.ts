import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { test } from 'node:test';
import { benign, fuzz, nastyTerm, rawSearch, termShapes, withoutStrings } from '../../test/fuzz';
import { lokiQuery, nativeLokiQuery } from './loki-query';

const SELECTOR = '{service_name=~".+"}';

test('words become line filters without case, before the JSON parser and its label filters', () => {
  assert.deepEqual(lokiQuery(''), { query: SELECTOR, pushed: [], local: [] });
  assert.equal(
    lokiQuery('Timeout "card declined" -healthcheck').query,
    `${SELECTOR} |~ "(?i)Timeout" |~ "(?i)card declined" !~ "(?i)healthcheck"`,
  );
  assert.equal(lokiQuery('payment env:prod').query, `${SELECTOR} |~ "(?i)payment" | json | env=~"(?i).*prod.*"`);
  // Regular expressions are RE2 on both sides; only the case flag carries over.
  assert.equal(lokiQuery('/time.?out/i').query, `${SELECTOR} |~ "(?i)time.?out"`);
  assert.deepEqual(lokiQuery('/time.?out/s').local, ['/time.?out/s']);
});

test('fields match any part of a value as Logline does, under every name Logline reads them by', () => {
  const cases: [string, string][] = [
    ['route:/orders*', '| json | route=~"(?i)/orders.*"'],
    ['http.route:pay', '| json | http_route=~"(?i).*pay.*"'],
    ['-env:dev', '| json | env!~"(?i).*dev.*"'],
    ['durationMs:>200', '| json | (durationMs>200 or duration>200 or duration_ms>200 or responseTime>200)'],
    [
      'status:5xx',
      '| json | ((status>=500 and status<=599) or (statusCode>=500 and statusCode<=599) or (status_code>=500 and status_code<=599) or (http_status_code>=500 and http_status_code<=599) or (http_response_status_code>=500 and http_response_status_code<=599))',
    ],
    [
      'level:error',
      '| json | (level=~"(?i).*error.*|50" or severity=~"(?i).*error.*|50" or detected_level=~"(?i).*error.*|50")',
    ],
    ['exists:userId', '| json | userId!=""'],
  ];
  for (const [input, pipeline] of cases) assert.equal(lokiQuery(input).query, `${SELECTOR} ${pipeline}`, input);
});

test('a service chooses the streams read, and what LogQL cannot say is left to Logline', () => {
  assert.equal(
    lokiQuery('service:checkout level:warn', '{job="x"}').query,
    '{service_name=~"(?i).*checkout.*"} | json | (level=~"(?i).*warn.*|40" or severity=~"(?i).*warn.*|40" or detected_level=~"(?i).*warn.*|40")',
  );
  const left = lokiQuery('env:prod changed:true last:15m -durationMs:>5');
  assert.equal(left.query, `${SELECTOR} | json | env=~"(?i).*prod.*"`);
  assert.deepEqual(left.local, ['changed:true', 'last:15m', '-durationMs:>5']);
  // One query reads one set of streams through one pipeline, so OR is Logline's.
  assert.deepEqual(lokiQuery('timeout OR refused'), { query: SELECTOR, pushed: [], local: ['timeout', 'refused'] });
});

test('LogQL typed as it is, or pipeline stages that read the connection’s streams', () => {
  assert.equal(nativeLokiQuery('{app="api"} |= "x"'), '{app="api"} |= "x"');
  assert.equal(nativeLokiQuery('|= "trace-1"', '{job="api"}'), '{job="api"} |= "trace-1"');
  assert.equal(nativeLokiQuery('  '), SELECTOR);
});

// A term typed with quotes, backslashes, and operator characters stays inside one string literal, and the
// regular expression in it (RE2 syntax, which is plain here) matches the typed text and nothing else. FUZZ_RUNS and FUZZ_SEED search further.
/** The strings in a query, decoded: Go and JSON write them alike. */
function stringsIn(query: string): string[] {
  return (query.match(/"(?:\\.|[^"\\])*"/gs) ?? []).map((literal) => JSON.parse(literal) as string);
}

test('LogQL: a quoted term with operator characters keeps the structure of a plain word', async () => {
  await fc.assert(
    fc.property(nastyTerm, fc.constantFrom(...termShapes), (term, shape) => {
      const actual = lokiQuery(shape(JSON.stringify(term)));
      const expected = lokiQuery(shape(JSON.stringify(benign(term))));
      assert.equal(withoutStrings(actual.query), withoutStrings(expected.query), actual.query);
    }),
    fuzz(1500),
  );
});

test('LogQL: the expression made from a typed term matches the term, and not a text without it', async () => {
  await fc.assert(
    fc.property(nastyTerm, fc.constantFrom('', 'user:'), (term, field) => {
      const patterns = stringsIn(lokiQuery(`${field}${JSON.stringify(term)}`).query).filter((text) =>
        text.startsWith('(?i)'),
      );
      assert.ok(patterns.length);
      for (const pattern of patterns) {
        const expression = new RegExp(pattern.slice(4), 'su');
        assert.ok(expression.test(`before ${term} after`), pattern);
        if (!term.includes('*')) assert.ok(!expression.test(term.slice(0, -1)), pattern);
      }
    }),
    fuzz(500),
  );
});

test('LogQL: any search text gives a query whose strings are all closed', async () => {
  await fc.assert(
    fc.property(rawSearch, (input) => {
      assert.ok(!withoutStrings(lokiQuery(input).query).replaceAll('""', '').includes('"'), input);
    }),
    fuzz(1000),
  );
});
