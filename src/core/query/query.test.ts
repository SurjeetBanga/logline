import assert from 'node:assert/strict';
import test from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { parseLogLine } from '../log-event';
import { matchesQuery, numberReader, parseQuery, queryError, textReader } from './query';
import { queryError as webviewQueryError } from './query-validation';
import type { LogEvent } from '../types';

const event: LogEvent = {
  id: 1,
  level: 'error',
  message: 'Database timeout',
  raw: '{"service":"api","status":503}',
  fields: { service: 'api', status: 503, requestId: 'abc-123' },
};

test('supports field filters, phrases, negation and OR', () => {
  assert.equal(matchesQuery(event, 'level:error service:api status:5xx'), true);
  assert.equal(matchesQuery(event, 'service:web OR requestId:abc'), true);
  assert.equal(matchesQuery(event, '"database timeout" -service:web'), true);
  assert.equal(matchesQuery(event, 'status:200'), false);
  assert.equal(parseQuery('service:api OR level:error').length, 2);
});

test('supports exists, status wildcards and exact status', () => {
  assert.equal(matchesQuery(event, 'exists:requestId'), true);
  assert.equal(matchesQuery(event, 'exists:missingField'), false);
  assert.equal(matchesQuery(event, '-exists:missingField'), true);
  assert.equal(matchesQuery(event, 'status:503'), true);
  assert.equal(matchesQuery(event, 'status:200'), false);
  assert.equal(matchesQuery(event, 'status:5xx'), true);
  assert.equal(matchesQuery(event, 'status:2xx'), false);
});

test('supports numeric comparisons and ranges', () => {
  assert.equal(matchesQuery(event, 'status:>500'), true);
  assert.equal(matchesQuery(event, 'status:>=503'), true);
  assert.equal(matchesQuery(event, 'status:<500'), false);
  assert.equal(matchesQuery(event, 'status:[500 TO 599]'), true);
  assert.equal(matchesQuery(event, 'status:[100 TO 199]'), false);
});

test('compares levels: level:>=error is errors and fatals, under any of their names', () => {
  const at = (level: string, query: string) => matchesQuery({ ...event, level }, query);
  for (const level of ['error', 'fatal', 'ERROR', 'critical']) assert.equal(at(level, 'level:>=error'), true, level);
  for (const level of ['warn', 'info', 'debug', 'trace']) assert.equal(at(level, 'level:>=error'), false, level);
  assert.equal(at('warning', 'level:>=warn'), true);
  assert.equal(at('error', 'level:>warn'), true);
  assert.equal(at('warn', 'level:>warn'), false);
  assert.equal(at('debug', 'level:<info'), true);
  assert.equal(at('info', 'level:<=info'), true);
  assert.equal(at('trace', 'level:<trace'), false, 'nothing is quieter than trace');
  assert.equal(at('error', '-level:>=error'), false);
  assert.equal(at('error', 'level:>=ERR'), true, 'a level by another name');
  assert.equal(queryError('level:>=error'), undefined);
  // A word Logline does not know as a level is searched for as written.
  assert.equal(at('error', 'level:>=loud'), false);
});

test("an agent session's source is left out with a wildcard", () => {
  assert.equal(matchesQuery({ ...event, serverId: 'agent:claude-code' }, 'level:>=error -serverId:agent:*'), false);
  assert.equal(matchesQuery({ ...event, serverId: 'cmd:1' }, 'level:>=error -serverId:agent:*'), true);
  assert.equal(matchesQuery({ ...event, serverId: undefined }, 'level:>=error -serverId:agent:*'), true);
});

test('supports regex matching, including invalid patterns', () => {
  assert.equal(matchesQuery(event, 'message:/time.?out/i'), true);
  assert.equal(matchesQuery(event, 'message:/nomatch/'), false);
  assert.equal(matchesQuery(event, 'message:/[/'), false);
});

test('reports unsupported regex flags and keeps route values literal', () => {
  assert.match(queryError('message:/error/v')!, /Unsupported regular expression flag/);
  assert.match(queryError(String.raw`message:/(a)\1/`)!, /Unsupported|invalid regular expression syntax/);
  assert.equal(queryError('path:/users/42'), undefined);
  assert.equal(queryError('path:/api/users'), undefined);
  assert.equal(queryError('/api/users'), undefined);
  assert.equal(webviewQueryError('path:/api/users'), undefined);
  assert.match(webviewQueryError('message:/error/v')!, /Unsupported regular expression flag/);
  assert.equal(
    matchesQuery({ id: 2, level: 'info', message: 'GET', fields: { path: '/api/users' } }, 'path:/api/users'),
    true,
  );
});

test('rejects regexes with catastrophic nested quantifiers', () => {
  const hostile = { id: 9, level: 'info', message: `${'a'.repeat(30)}!` };
  assert.equal(matchesQuery(hostile, 'message:/(a+)+$/'), false);
  assert.equal(matchesQuery(hostile, 'message:/a+!$/'), true);
});

test('regex preserves uppercase escapes, character classes and explicit case flags', () => {
  const value = { id: 42, level: 'info', message: 'ABC', timestampMs: 1234 };
  assert.equal(matchesQuery(value, String.raw`message:/^\D+$/`), true);
  assert.equal(matchesQuery(value, String.raw`message:/^\d+$/`), false);
  assert.equal(matchesQuery(value, 'message:/^[A-Z]+$/'), true);
  assert.equal(matchesQuery(value, 'message:/^abc$/'), false);
  assert.equal(matchesQuery(value, 'message:/^abc$/i'), true);
  assert.equal(matchesQuery(value, 'message:abc'), true);
  assert.equal(matchesQuery(value, 'id:42 timestampMs:>1000'), true);
  assert.equal(matchesQuery(value, 'exists:toString'), false);
});

test('literal path filters are not mistaken for regular expressions', () => {
  const route = parseLogLine('{"message":"request","path":"/users/42"}', 'stdout', 1, new Date());
  assert.equal(matchesQuery(route, 'path:/users/42'), true);
  assert.equal(matchesQuery(route, 'path:/users/99'), false);
});

test('global and sticky regex queries start fresh for every event and scan', () => {
  const events = ['error', 'error', 'ok', 'error'].map((message, id) => ({ id, level: 'info', message }));
  for (const flags of ['g', 'y', 'gy']) {
    const parsed = parseQuery(`message:/error/${flags}`);
    for (let scan = 0; scan < 2; scan++) {
      assert.deepEqual(
        events.map((event) => matchesQuery(event, parsed)),
        [true, true, false, true],
      );
    }
  }
});

test('thousands of new patterns in one turn of the event loop all compile, and a held query still matches', () => {
  // Bounded, so no plan answers them natively and each one is compiled by RE2.
  const held = parseQuery('message:/retry.+held/');
  for (let i = 0; i < 20_000; i++) assert.equal(queryError(`message:/retry.+${i}/`), undefined, `pattern ${i}`);
  assert.equal(matchesQuery({ id: 1, level: 'info', message: 'retry 3 held' }, held), true);
  assert.equal(matchesQuery({ id: 2, level: 'info', message: 'retry 19999' }, 'message:/retry.+19999/'), true);
});

test('resolves field aliases', () => {
  assert.equal(matchesQuery(event, 'severity:error'), true);
  assert.equal(matchesQuery(event, 'statuscode:503'), true);
  assert.equal(matchesQuery(event, 'service_name:api'), true);
  assert.equal(matchesQuery(event, 'request_id:abc-123'), true);
});

test('a colon inside a pasted value does not create a field filter', () => {
  const event = parseLogLine(
    '{"level":"info","message":"GET http://api.internal/health took 12ms","service":"web"}',
    'stdout',
    1,
    new Date(),
  );
  assert.equal(matchesQuery(event, 'http://api.internal'), true);
  assert.equal(matchesQuery(event, 'http://nope.internal'), false);
  assert.equal(matchesQuery(event, 'service:web'), true, 'real field filters still parse');
  assert.equal(parseQuery('http://api')[0][0].field, undefined);
  assert.equal(parseQuery('service:web')[0][0].field, 'service');
  assert.equal(parseQuery('12:30:05')[0][0].field, undefined, 'a bare clock time is free text');
});

test('numeric comparisons ignore non-numeric field values instead of matching them', () => {
  const numeric = parseLogLine('{"message":"x","durationMs":250}', 'stdout', 1, new Date());
  const textual = parseLogLine('{"message":"x","durationMs":"fast"}', 'stdout', 2, new Date());
  assert.equal(matchesQuery(numeric, 'durationMs:>200'), true);
  assert.equal(matchesQuery(numeric, 'durationMs:>900'), false);
  assert.equal(matchesQuery(textual, 'durationMs:>200'), false);
  assert.equal(matchesQuery(textual, 'durationMs:fast'), true, 'text still matches as a substring');
});

test('a field filter matches the name as typed, whichever variant the log uses', () => {
  const camel = parseLogLine(
    '{"level":"info","message":"hb","statusCode":200,"durationMs":30}',
    'stdout',
    1,
    new Date(),
  );
  const snake = parseLogLine('{"level":"info","message":"hb","status":200,"duration":30}', 'stdout', 2, new Date());
  for (const event of [camel, snake]) {
    assert.equal(matchesQuery(event, 'statusCode:200'), true);
    assert.equal(matchesQuery(event, 'status:200'), true);
    assert.equal(matchesQuery(event, 'status:2xx'), true);
    assert.equal(matchesQuery(event, 'statusCode:>=200'), true);
    assert.equal(matchesQuery(event, 'statusCode:404'), false);
    assert.equal(matchesQuery(event, 'duration:>10'), true);
    assert.equal(matchesQuery(event, 'durationMs:>10'), true);
  }
  assert.equal(matchesQuery(camel, 'msg:hb'), true, 'message aliases still resolve');
  assert.equal(matchesQuery(camel, 'severity:info'), true, 'level aliases still resolve');
});

test('server and session metadata are searchable even when not duplicated in fields', () => {
  const event = { id: 1, level: 'info', message: 'ok', serverId: 'api', server: 'API', sessionId: 's1' };
  assert.equal(matchesQuery(event, 'serverId:api'), true);
  assert.equal(matchesQuery(event, 'server:api'), true);
  assert.equal(matchesQuery(event, 'sessionId:s1'), true);
});

test('task lifecycle metadata is searchable by field, including the joined dependency list', () => {
  const event: LogEvent = {
    id: 1,
    level: 'info',
    message: 'Task started',
    taskName: 'Build API',
    taskType: 'shell',
    taskState: 'running',
    dependencies: ['Lint', 'Generate types'],
    dependencyState: 'pending',
    exitReason: 'exit code 1',
  };
  assert.equal(matchesQuery(event, 'taskName:"Build API"'), true);
  assert.equal(matchesQuery(event, 'taskType:shell'), true);
  assert.equal(matchesQuery(event, 'taskState:running'), true);
  assert.equal(matchesQuery(event, 'dependencyState:pending'), true);
  assert.equal(matchesQuery(event, 'exitReason:"exit code 1"'), true);
  assert.equal(matchesQuery(event, 'dependencies:Lint'), true, 'dependencies is searched as its comma-joined text');
  assert.equal(matchesQuery(event, 'taskName:"Other task"'), false);
});

test('parentSpanId resolves through its alias group like the other trace fields', () => {
  const camel = parseLogLine('{"message":"x","parentSpanId":"p1"}', 'stdout', 1, new Date());
  const snake = parseLogLine('{"message":"x","parent_span_id":"p1"}', 'stdout', 2, new Date());
  const short = parseLogLine('{"message":"x","parentId":"p1"}', 'stdout', 3, new Date());
  for (const event of [camel, snake, short]) assert.equal(matchesQuery(event, 'parentSpanId:p1'), true);
});

test('an exact field name wins over its alias group', () => {
  const both = parseLogLine('{"level":"info","message":"x","status":500,"statusCode":200}', 'stdout', 1, new Date());
  assert.equal(matchesQuery(both, 'status:500'), true);
  assert.equal(matchesQuery(both, 'statusCode:200'), true);
  assert.equal(matchesQuery(both, 'status:200'), false);
  assert.equal(matchesQuery(both, 'statusCode:500'), false);
});

test('a * in a field value matches the whole value, any text in its place', () => {
  const event = parseLogLine(JSON.stringify({ service: 'checkout-api', message: 'paid' }), 'stdout', 1, new Date());
  const matches = (query: string) => matchesQuery(event, parseQuery(query));
  assert.equal(matches('service:checkout*'), true);
  assert.equal(matches('service:*-api'), true);
  assert.equal(matches('service:CHECK*API'), true, 'without case');
  assert.equal(matches('service:api*'), false, 'the value starts with checkout');
  assert.equal(matches('service:checkout'), true, 'a value without * still matches a part');
  assert.equal(matches('service:"checkout*"'), false, 'quoted, * is a character');
  assert.equal(matches('region:*'), false, 'a field the event lacks');
  assert.equal(matches('-service:check*'), false);
});

test('a * in free text stands for any text, except in quotes', () => {
  const event = parseLogLine('connection refused by db', 'stdout', 1, new Date());
  const matches = (query: string) => matchesQuery(event, parseQuery(query));
  assert.equal(matches('connect*'), true);
  assert.equal(matches('conn*by'), true);
  assert.equal(matches('"connect*"'), false);
  assert.equal(matches('-connect*'), false);
});

test('numberReader finds a number under a field or its aliases, as getField would', () => {
  const status = numberReader(['statusCode', 'status']);
  const withFields = (fields: Record<string, unknown>) => ({ id: 1, message: '', fields }) as unknown as LogEvent;
  assert.equal(status(withFields({ statusCode: 503 })), 503);
  assert.equal(status(withFields({ status: '404' })), 404);
  assert.equal(status(withFields({ status_code: 201 })), 201);
  assert.equal(status(withFields({ statusCode: 'n/a', 'http.response.status_code': 500 })), 500);
  assert.equal(status(withFields({ status: '' })), undefined);
  assert.equal(status(withFields({ tags: 'env:prod,status:418' })), 418);
  assert.equal(status(withFields({})), undefined);
  assert.equal(status({ id: 1, message: '' } as LogEvent), undefined);
  assert.equal(numberReader(['id'])(withFields({})), 1);
});

test('textReader finds an id under a field or its aliases, as text', () => {
  const requestId = textReader('requestId');
  const withFields = (fields: Record<string, unknown>) => ({ id: 1, message: '', fields }) as unknown as LogEvent;
  assert.equal(requestId(withFields({ requestId: 'req_1' })), 'req_1');
  assert.equal(requestId(withFields({ request_id: 42 })), '42');
  assert.equal(requestId(withFields({ requestId: '', 'req.id': 'r2' })), 'r2');
  assert.equal(requestId(withFields({ requestId: true })), undefined);
  assert.equal(requestId(withFields({ tags: 'requestId:r3' })), 'r3');
  assert.equal(requestId(withFields({ tags: 'env:prod' })), undefined);
  assert.equal(requestId({ id: 1, message: '' } as LogEvent), undefined);
});

test('a regular expression no query holds is freed, so searches keep compiling after thousands of patterns', async () => {
  // RE2's WebAssembly heap is fixed; without freeing, it is full after about 9,000 short patterns. Patterns are freed
  // after garbage collection, which this test asks for so it does not depend on when the runtime collects.
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  for (let i = 0; i < 12_000; i++) {
    parseQuery(`/timeout.${i}/`);
    if (i % 1000 === 999) {
      collect();
      await new Promise(setImmediate);
    }
  }
  assert.equal(queryError('/timeout/'), undefined);
  assert.equal(matchesQuery(event, parseQuery('/time+out/i')), true);
});
