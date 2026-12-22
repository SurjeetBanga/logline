import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alertSource, MAX_ALERTS, readAlerts, type AlertRule } from './alert-rules';
import { normalizeSetting } from './settings';

const problemOf = (rule: Record<string, unknown>) =>
  readAlerts([{ name: 'a', kind: 'errorRate', ...rule }]).problems[0]?.problem ?? 'none';

test('a rule is read with its defaults, and a silence needs no threshold', () => {
  assert.deepEqual(
    readAlerts([
      { name: '  api\nerrors ', kind: 'errorRate', source: ' api ', search: ' path:/orders ' },
      { name: 'slow', kind: 'p95', source: '', search: '' },
      { name: 'worker', kind: 'silence', source: 'worker', threshold: 'ignored', windowSeconds: 30 },
    ]),
    {
      rules: [
        {
          name: 'api errors',
          kind: 'errorRate',
          threshold: 5,
          windowSeconds: 120,
          source: 'api',
          search: 'path:/orders',
        },
        { name: 'slow', kind: 'p95', threshold: 1000, windowSeconds: 120 },
        { name: 'worker', kind: 'silence', threshold: 0, windowSeconds: 30, source: 'worker' },
      ],
      problems: [],
    },
  );
  assert.deepEqual(readAlerts(undefined), { rules: [], problems: [] });
  assert.deepEqual(readAlerts({ name: 'a' }), { rules: [], problems: [] });
});

test('a rule that cannot be used says why, and leaves the others alone', () => {
  assert.equal(problemOf({}), 'none');
  assert.equal(problemOf({ kind: 'rate' }), 'The kind must be errorRate, p95, or silence.');
  assert.equal(problemOf({ threshold: 100 }), 'The threshold must be a percentage from 0 to 99.');
  assert.equal(problemOf({ threshold: '5' }), 'The threshold must be a percentage from 0 to 99.');
  assert.match(problemOf({ kind: 'p95', threshold: 0 }), /duration from 1 to 3600000 milliseconds/);
  assert.equal(problemOf({ windowSeconds: 5 }), 'The window must be a whole number of seconds from 10 to 3600.');
  assert.equal(problemOf({ windowSeconds: 1e9 }), 'The window must be a whole number of seconds from 10 to 3600.');
  assert.match(problemOf({ windowSeconds: 30.5 }), /whole number of seconds/);
  assert.match(problemOf({ source: ['api'] }), /source must be text/);
  assert.match(problemOf({ source: 'a'.repeat(201) }), /at most 200 characters/);
  assert.match(problemOf({ source: '*a*a*a*a*a' }), /at most 4 wildcards/);
  assert.match(problemOf({ search: 4 }), /search must be text/);
  assert.match(problemOf({ search: 'x'.repeat(181) }), /at most 180 characters/);
  assert.match(problemOf({ search: '/(unclosed/' }), /^The search cannot be used: /);
  assert.match(problemOf({ search: 'timeout OR last:5m' }), /time range of its own/);
  assert.match(problemOf({ search: 'timestamp:[* TO *]' }), /time range of its own/);
  assert.match(problemOf({ search: 'level:error | count by route' }), /ends in a summary/);
  assert.equal(problemOf({ search: 'id | name' }), 'none');
  const { rules, problems } = readAlerts([
    null,
    'x',
    { kind: 'p95' },
    { name: 'a', kind: 'p95' },
    { name: 'a', kind: 'silence' },
  ]);
  assert.deepEqual(
    rules.map((rule) => rule.kind),
    ['p95'],
  );
  assert.deepEqual(problems, [
    { name: 'Alert 1', problem: 'It has no name.' },
    { name: 'Alert 2', problem: 'It has no name.' },
    { name: 'Alert 3', problem: 'It has no name.' },
    { name: 'a', problem: 'Another alert has this name.' },
  ]);
});

test('only so many rules are used, and the rest are reported once', () => {
  const many = Array.from({ length: 500 }, (_, index) => ({ name: `a${index}`, kind: 'p95' }));
  const kept = normalizeSetting('alerts', many, []);
  for (const value of [many, kept]) {
    const { rules, problems } = readAlerts(value);
    assert.equal(rules.length, MAX_ALERTS);
    assert.deepEqual(problems, [{ name: 'a20', problem: 'Only the first 20 alerts are used.' }]);
  }
  assert.deepEqual(normalizeSetting('alerts', 'x', []), []);
});

test('a source is matched whole, by name or id, with * for any text', () => {
  const watches = (source?: string) =>
    alertSource({
      name: 'a',
      kind: 'p95',
      threshold: 1,
      windowSeconds: 10,
      ...(source ? { source } : {}),
    } as AlertRule);
  assert.equal(watches()('any', undefined), true);
  assert.equal(watches('api')('terminal:1', 'API'), true);
  assert.equal(watches('api')('terminal:1', 'api-2'), false);
  assert.equal(watches('api*')('terminal:1', 'api-2'), true);
  assert.equal(watches('terminal:1')('terminal:1', 'api'), true);
});
