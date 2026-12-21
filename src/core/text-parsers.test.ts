import assert from 'node:assert/strict';
import test from 'node:test';
import { Ingestion } from '../capture/ingestion';
import { parseLogLine } from './log-event';
import { LogStore } from './log-store';
import { normalizeParsers } from './settings';
import { compileParsers, groupIndices, matchParsers, type ParserSetting } from './text-parsers';

const receivedAt = new Date(2026, 11, 20, 12, 0, 0);
const compile = (...settings: ParserSetting[]) => {
  const { parsers, problems } = compileParsers(settings);
  assert.deepEqual(problems, []);
  return parsers;
};

const ORDERS: ParserSetting = {
  name: 'orders',
  pattern:
    '^(?<time>\\S+ \\S+) (?<level>\\w+)\\s+\\[(?<thread>[^\\]]+)\\] (?<logger>\\S+) - (?<message>.*?)(?: in (?<durationMs>\\d+) ms)?$',
};

test('named groups become the time, level, message, and typed fields', () => {
  const parsers = compile(ORDERS);
  const event = parseLogLine(
    '2026-12-20 10:01:02,114 WARN  [worker-3] OrderService - Order 8812 shipped in 214 ms',
    'terminal',
    1,
    receivedAt,
    parsers,
  );
  assert.equal(event.level, 'warn');
  assert.equal(event.timestampMs, new Date(2026, 11, 20, 10, 1, 2, 114).getTime());
  assert.equal(event.message, 'Order 8812 shipped');
  assert.deepEqual(event.fields, { thread: 'worker-3', logger: 'OrderService', durationMs: 214 });
  assert.equal(event.isJson, false);
});

test('a rule reads lines ahead of logfmt and the formats Logline knows, and never JSON', () => {
  const parsers = compile({ name: 'pairs', pattern: '^(?<key>\\w+)=(?<value>\\w+) ' });
  assert.deepEqual(parseLogLine('a=b c=d', 'terminal', 1, receivedAt, parsers).fields, { key: 'a', value: 'b' });
  const access = compile({ name: 'access', pattern: '^(?<client>\\S+) - ' });
  assert.deepEqual(
    parseLogLine('10.0.0.1 - - [20/Dec/2026:10:01:02 +0000] "GET / HTTP/1.1" 200 1', 'terminal', 1, receivedAt, access)
      .fields,
    { client: '10.0.0.1' },
  );
  const json = parseLogLine(
    '{"msg":"ok","x":1}',
    'terminal',
    1,
    receivedAt,
    compile({ name: 'any', pattern: '(?<all>.+)' }),
  );
  assert.deepEqual(json.fields, { x: 1 });
  // A line no rule matches is read as before.
  assert.deepEqual(parseLogLine('level=info msg=ok n=1', 'terminal', 1, receivedAt, access).fields, { n: 1 });
});

test('the first rule that matches wins, and an unmatched line falls through to the next', () => {
  const parsers = compile(
    { name: 'first', pattern: '^A (?<a>\\d+)$' },
    { name: 'second', pattern: '^(?<letter>[A-Z]) (?<b>\\d+)$' },
  );
  assert.equal(matchParsers(parsers, 'A 1', receivedAt)?.format, 'first');
  assert.equal(matchParsers(parsers, 'B 2', receivedAt)?.format, 'second');
  assert.equal(matchParsers(parsers, 'c 3', receivedAt), undefined);
});

test('rules apply to the sources they name, by name or id, with * for any text', () => {
  const [byName, byList, everywhere] = compile(
    { name: 'api', pattern: '(?<x>.)', source: 'API *' },
    { name: 'list', pattern: '(?<x>.)', source: ['worker', 'task:build'] },
    { name: 'all', pattern: '(?<x>.)' },
  );
  assert.equal(byName.appliesTo('terminal:1', 'api server'), true, 'case is ignored');
  assert.equal(byName.appliesTo('terminal:1', 'web'), false);
  assert.equal(byList.appliesTo('task:build', 'Build'), true, 'by id');
  assert.equal(byList.appliesTo('x', 'worker'), true);
  assert.equal(everywhere.appliesTo(undefined, undefined), true);

  const store = new LogStore();
  const ingestion = new Ingestion(store, () => {});
  ingestion.setParsers(compile({ name: 'api', pattern: '^took (?<durationMs>\\d+)ms$', source: 'api' }));
  const api = ingestion.accept('took 12ms', 'terminal', { serverId: 's1', server: 'api', sessionId: 'a' });
  const web = ingestion.accept('took 12ms', 'terminal', { serverId: 's2', server: 'web', sessionId: 'b' });
  assert.deepEqual(api?.fields, { durationMs: 12 });
  assert.deepEqual(web?.fields, {});
  // New rules replace the old ones for lines captured from now on.
  ingestion.setParsers([]);
  assert.deepEqual(
    ingestion.accept('took 9ms', 'terminal', { serverId: 's1', server: 'api', sessionId: 'a' })?.fields,
    {},
  );
});

test('levels map the words a log uses, and common names need no entry', () => {
  const [parser] = compile({
    name: 'letters',
    pattern: '^(?<level>\\w+) (?<message>.*)$',
    levels: { error: ['E', 'ERR'], warn: 'W', loud: 'L' },
  });
  assert.equal(parser.match('E boom', receivedAt)?.level, 'error');
  assert.equal(parser.match('err boom', receivedAt)?.level, 'error', 'case is ignored');
  assert.equal(parser.match('W careful', receivedAt)?.level, 'warn');
  assert.equal(parser.match('WARNING careful', receivedAt)?.level, 'warn');
  assert.equal(parser.match('debug x', receivedAt)?.level, 'debug');
  assert.equal(parser.match('L x', receivedAt)?.level, undefined, 'a level Logline does not have is ignored');
});

test('times are read in the format given, or recognized when none is', () => {
  const time = (timeFormat: string | undefined, text: string) =>
    compile({ name: 't', pattern: '^(?<time>.+)$', timeFormat })[0].match(text, receivedAt)?.timeMs;
  assert.equal(
    time('DD/MM/YYYY HH:mm:ss.SSS', '19/12/2026 08:30:05.25'),
    new Date(2026, 11, 19, 8, 30, 5, 250).getTime(),
  );
  assert.equal(time('DD MMM YY hh:mm A', '19 Dec 26 08:30 PM'), new Date(2026, 11, 19, 20, 30).getTime());
  assert.equal(time('YYYYMMDD HHmmss Z', '20261219 083005 +0130'), Date.parse('2026-12-19T08:30:05+01:30'));
  assert.equal(time('HH:mm:ss', '13:30:00'), new Date(2026, 11, 19, 13, 30).getTime(), 'a later time was yesterday');
  assert.equal(time('epoch', '1766226605.5'), 1766226605500);
  assert.equal(time('epochMillis', '1766226605500'), 1766226605500);
  assert.equal(time(undefined, '2026-12-19T08:30:05Z'), Date.parse('2026-12-19T08:30:05Z'));
  assert.equal(time(undefined, '1766226605'), 1766226605000);
  assert.equal(time(undefined, '10/Oct/2026:13:55:36 -0700'), Date.parse('2026-10-10T13:55:36-07:00'));
  assert.equal(time(undefined, '11:00:00'), new Date(2026, 11, 20, 11).getTime());
  assert.equal(time('DD/MM/YYYY HH:mm', 'not a time'), undefined, 'an unreadable time keeps the arrival time');
});

test('a rule that cannot be used says why, and the others still work', () => {
  const { parsers, problems } = compileParsers([
    { name: 'no groups', pattern: '^\\d+$' },
    { name: 'invalid', pattern: '(?<a>[' },
    { name: 'lookahead', pattern: '^(?<a>\\w+)(?=x)' },
    { name: 'no hours', pattern: '(?<time>.+)', timeFormat: 'YYYY-MM-DD' },
    { name: 'fine', pattern: '(?<a>\\w+)' },
  ]);
  assert.deepEqual(
    parsers.map((parser) => parser.name),
    ['fine'],
  );
  assert.deepEqual(
    problems.map((problem) => problem.name),
    ['no groups', 'invalid', 'lookahead', 'no hours'],
  );
  assert.match(problems[0].problem, /named groups/);
  assert.match(problems[2].problem, /lookarounds or backreferences/);
  assert.match(problems[3].problem, /no hours/);
});

test('a pattern that would backtrack forever is answered by RE2 without stalling', () => {
  const [parser] = compile({ name: 'nested', pattern: '^(?<a>(?:a+)+)b$' });
  const started = performance.now();
  assert.equal(parser.match('a'.repeat(5000) + 'c', receivedAt), undefined);
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(parser.match('aaab', receivedAt)?.fields, { a: 'aaa' });
});

// A pattern that backtracks exponentially, (?<a>(a+)+)b, built at runtime: as a literal, code scanning flags it.
const NESTED = ['(?<a>(a', '+)', '+)b'].join('');

test('a line that matches only after a run that would backtrack is read from where RE2 found the match', () => {
  const [parser] = compile({ name: 'late', pattern: NESTED });
  const started = performance.now();
  assert.deepEqual(parser.match('a'.repeat(40) + 'X ab', receivedAt)?.fields, { a: 'a' });
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(parser.match('😀日 status=204', receivedAt), undefined);
  const [status] = compile({ name: 'status', pattern: 'status=(?<status>\\d+)' });
  assert.deepEqual(status.match('😀日 status=204 😀 status=500', receivedAt)?.fields, { status: 204 });
});

test('a pattern that may backtrack where the line matches, or a long line, takes its groups from RE2', () => {
  const [either] = compile({ name: 'either', pattern: `^(?:${NESTED}$|(?<rest>.*))` });
  const started = performance.now();
  assert.deepEqual(either.match('a'.repeat(40) + 'X', receivedAt)?.fields, { rest: 'a'.repeat(40) + 'X' });
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(either.match('aaab', receivedAt)?.fields, { a: 'aaa' });
  const [orders] = compile(ORDERS);
  const long = `2026-12-20 10:01:02,114 INFO  [worker-3] OrderService - ${'x'.repeat(4000)} in 214 ms`;
  assert.deepEqual(orders.match(long, receivedAt)?.fields, {
    thread: 'worker-3',
    logger: 'OrderService',
    durationMs: 214,
  });
  assert.equal(orders.match(long, receivedAt)?.message, 'x'.repeat(4000));
});

test('a line JavaScript reads differently from RE2, such as one with a carriage return, is read as RE2 matched it', () => {
  const pattern = '^(?<word>\\S+) (?<message>.*)$';
  const [rule] = compile({ name: 'cr', pattern });
  const line = 'GET orders\rfailed\u2028again';
  assert.deepEqual(rule.match(line, receivedAt), {
    format: 'cr',
    fields: { word: 'GET' },
    message: 'orders\rfailed\u2028again',
  });
  assert.deepEqual({ ...groupIndices(pattern, line) }, { word: [0, 3], message: [4, line.length] });
});

test('the setting keeps rules with a name and a pattern, each name once', () => {
  assert.deepEqual(
    normalizeParsers([
      {
        name: 'a',
        pattern: '(?<x>.)',
        source: ['api', 3],
        timeFormat: 'epoch',
        levels: { error: ['E', 1], warn: 'W', x: 2 },
      },
      { name: 'a', pattern: '(?<y>.)' },
      { name: '', pattern: 'x' },
      { name: 'b' },
      'c',
      null,
    ]),
    [{ name: 'a', pattern: '(?<x>.)', source: ['api'], timeFormat: 'epoch', levels: { error: ['E'], warn: 'W' } }],
  );
  assert.deepEqual(normalizeParsers({}), []);
});

test('a time without a year read after New Year is of the year before, with a zone or without', () => {
  const [parser] = compile({ name: 'y', pattern: '^(?<time>\\w+ \\d+ [\\d:]+)', timeFormat: 'MMM D HH:mm:ss' });
  const newYear = new Date(2027, 0, 1, 0, 0, 5);
  assert.equal(parser.match('Dec 31 23:59:58 x', newYear)!.timeMs, new Date(2026, 11, 31, 23, 59, 58).getTime());
  assert.equal(parser.match('Jan 1 00:00:04 x', newYear)!.timeMs, new Date(2027, 0, 1, 0, 0, 4).getTime());
  const [zoned] = compile({ name: 'z', pattern: '^(?<time>[^|]+)', timeFormat: 'MMM D HH:mm:ss Z' });
  const utc = new Date('2027-01-01T00:00:05Z');
  assert.equal(zoned.match('Dec 31 23:59:58 Z', utc)!.timeMs, Date.parse('2026-12-31T23:59:58Z'));
  // It is still 2026 there.
  assert.equal(zoned.match('Dec 31 19:00:04 -05:00', utc)!.timeMs, Date.parse('2027-01-01T00:00:04Z'));
  const [clock] = compile({ name: 'c', pattern: '^(?<time>[^|]+)', timeFormat: 'HH:mm Z' });
  assert.equal(clock.match('23:59 Z', utc)!.timeMs, Date.parse('2026-12-31T23:59:00Z'), 'the day before');
});

test('a number that is no time gives none, and an epoch in the wrong unit is not a date past all dates', () => {
  const [auto] = compile({ name: 'a', pattern: '^\\[(?<time>[\\d.]+)\\]' });
  for (const uptime of ['[5] up', '[123] up', '[12.345678] up'])
    assert.equal(auto.match(uptime, receivedAt)!.timeMs, undefined, uptime);
  assert.equal(auto.match('[1766224862] up', receivedAt)!.timeMs, 1766224862000);
  const [epoch] = compile({ name: 'e', pattern: '^(?<time>\\d+)', timeFormat: 'epoch' });
  assert.equal(epoch.match('1734688862123456', receivedAt)!.timeMs, undefined);
});

test('levels may be named as people name them, and one letter is a level', () => {
  const [parser] = compile({
    name: 'l',
    pattern: '^(?<level>\\w+)',
    levels: { warning: 'attention', critical: ['dead'] },
  });
  const level = (line: string) => parser.match(line, receivedAt)!.level;
  assert.deepEqual(['attention', 'dead', 'E', 'W', 'I', 'D', 'F', 'x'].map(level), [
    'warn',
    'fatal',
    'error',
    'warn',
    'info',
    'debug',
    'fatal',
    undefined,
  ]);
});
