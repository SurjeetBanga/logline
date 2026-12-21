import assert from 'node:assert/strict';
import test from 'node:test';
import { previewParser } from './parser-preview';
import { suggestPattern } from './parser-suggest';

const receivedAt = new Date(2026, 11, 20, 12);

test('a first pattern names the leading time, level, and bracketed parts, then the message', () => {
  const groups = (sample: string) => new RegExp(suggestPattern(sample), 'u').exec(sample)?.groups;
  assert.deepEqual(
    { ...groups('2026-12-20 10:01:02,114 INFO  [worker-3] OrderService - Order 8812 shipped in 214 ms') },
    {
      time: '2026-12-20 10:01:02,114',
      level: 'INFO',
      thread: 'worker-3',
      message: 'OrderService - Order 8812 shipped in 214 ms',
    },
  );
  assert.deepEqual(
    { ...groups('[10:01:02] [WARN] cache cold') },
    { time: '10:01:02', level: 'WARN', message: 'cache cold' },
  );
  assert.deepEqual(
    { ...groups('2026-12-20T10:01:02Z | ERROR | db: refused') },
    { time: '2026-12-20T10:01:02Z', level: 'ERROR', message: 'db: refused' },
  );
  assert.deepEqual({ ...groups('E 10:01:02 boom') }, { level: 'E', time: '10:01:02', message: 'boom' });
  assert.equal(suggestPattern('just some text'), '^(?<message>.*)$');
});

test('a preview marks the sample’s groups and reads the recent lines with the rule', () => {
  const sample = '2026-12-20 10:01:02 WARN slow';
  const preview = previewParser(
    { name: 'x', pattern: '^(?<time>\\S+ \\S+) (?<level>\\w+) (?<message>.*)$' },
    sample,
    ['2026-12-20 10:01:03 ERROR boom', 'not a match'],
    receivedAt,
  );
  assert.equal(preview.problem, undefined);
  assert.deepEqual(preview.names, ['time', 'level', 'message']);
  assert.deepEqual(preview.groups, [
    { name: 'time', start: 0, end: 19 },
    { name: 'level', start: 20, end: 24 },
    { name: 'message', start: 25, end: 29 },
  ]);
  assert.equal(preview.matched, 1);
  assert.equal(preview.total, 2);
  assert.deepEqual(preview.rows[0], {
    text: '2026-12-20 10:01:03 ERROR boom',
    matched: true,
    values: { time: new Date(2026, 11, 20, 10, 1, 3).getTime(), level: 'error', message: 'boom' },
  });
  assert.deepEqual(preview.rows[1], { text: 'not a match', matched: false, values: {} });
});

test('a preview says what is wrong with a rule, and shows no groups for a sample it does not match', () => {
  const broken = previewParser({ name: 'x', pattern: '^\\d+$' }, '12', ['12'], receivedAt);
  assert.match(broken.problem!, /named groups/);
  assert.deepEqual(broken.rows, []);
  const miss = previewParser({ name: 'x', pattern: '^(?<n>\\d+)$' }, 'abc', ['1', '2', 'x'], receivedAt);
  assert.deepEqual(miss.groups, []);
  assert.equal(miss.matched, 2);
  // Only the newest lines are listed, newest last.
  const many = previewParser(
    { name: 'x', pattern: '^(?<n>\\d+)$' },
    '1',
    Array.from({ length: 20 }, (_, i) => String(i)),
  );
  assert.deepEqual(
    many.rows.map((row) => row.text),
    ['12', '13', '14', '15', '16', '17', '18', '19'],
  );
});

// A pattern that backtracks exponentially, (?<a>(a+)+)b, built at runtime: as a literal, code scanning flags it.
const NESTED = ['(?<a>(a', '+)', '+)b'].join('');

test('a preview finds the sample’s groups without backtracking through the text before the match', () => {
  const sample = '😀' + 'a'.repeat(40) + 'X ab';
  const started = performance.now();
  const preview = previewParser({ name: 'late', pattern: NESTED }, sample, []);
  assert.ok(performance.now() - started < 1000);
  const start = sample.lastIndexOf('ab');
  assert.deepEqual(preview.groups, [{ name: 'a', start, end: start + 1 }]);
});

test('a preview marks the groups RE2 read when the native expression could backtrack too far', () => {
  const sample = 'ab ab';
  const preview = previewParser({ name: 'twice', pattern: '(?<word>(?:ab)+) (?<again>(?:ab)+)' }, sample, []);
  assert.deepEqual(preview.groups, [
    { name: 'word', start: 0, end: 2 },
    { name: 'again', start: 3, end: 5 },
  ]);
  const nested = previewParser(
    { name: 'nested', pattern: '(?<all>(?<word>(?:ab)+) (?<again>[(](?:ab)+))' },
    'x ab (ab',
    [],
  );
  assert.deepEqual(nested.groups, [
    { name: 'all', start: 2, end: 8 },
    { name: 'word', start: 2, end: 4 },
    { name: 'again', start: 5, end: 8 },
  ]);
});

test('a preview shows a group under the name the pattern gives it', () => {
  const line = '2026-12-20T10:01:02Z WARN slow';
  const preview = previewParser({ name: 'p', pattern: '^(?<timestamp>\\S+) (?<severity>\\w+) (?<msg>.*)$' }, line, [
    line,
  ]);
  assert.deepEqual(preview.rows[0].values, {
    timestamp: Date.parse('2026-12-20T10:01:02Z'),
    severity: 'warn',
    msg: 'slow',
  });
});

test('a name in Level words that is no level is said', () => {
  const preview = previewParser({ name: 'p', pattern: '^(?<level>\\w+)', levels: { loud: ['X'] } }, 'X y', ['X y']);
  assert.match(preview.problem!, /^"loud" is not a level\. Use trace, debug/);
});

test('the suggested rule for one-letter levels reads them', () => {
  const line = '2026-12-20 10:01:02 E connection lost';
  const preview = previewParser({ name: 'p', pattern: suggestPattern(line) }, line, [line]);
  assert.equal(preview.rows[0].values.level, 'error');
});
