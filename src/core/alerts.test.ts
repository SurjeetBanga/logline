import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAlerts, type AlertSetting } from './alert-rules';
import { alertDetail, AlertMonitor, alertText, MAX_SAMPLES, spanSeconds, spanText } from './alerts';
import { matchesQuery } from './query/query';
import type { LogEvent } from './types';

const START = Date.parse('2026-12-21T10:00:00Z');

/** A monitor whose clock the test moves, `seconds` at a time, looking every two as the window does. */
function monitor(...settings: AlertSetting[]) {
  const { rules, problems } = readAlerts(settings);
  assert.deepEqual(problems, []);
  let now = START;
  let id = 0;
  let arrived: LogEvent[] = [];
  const running = new Set(['run']);
  const alerts = new AlertMonitor({ now: () => now, running: (session) => running.has(session) });
  alerts.setRules(rules);
  const log = (fields: LogEvent['fields'] = {}, extra: Partial<LogEvent> = {}) => {
    const event: LogEvent = {
      id: ++id,
      level: 'info',
      message: 'served',
      serverId: 'api',
      server: 'api',
      sessionId: 'run',
      timestampMs: now,
      fields,
      ...extra,
    };
    arrived.push(event);
    return event;
  };
  const look = () => {
    alerts.update(arrived);
    arrived = [];
    return alerts.firing();
  };
  const pass = (seconds: number) => {
    for (let left = seconds; left > 0; left -= 2) {
      now += Math.min(2, left) * 1000;
      look();
    }
    return alerts.firing();
  };
  /** `count` requests of which the first `failed` fail. */
  const requests = (count: number, failed: number, extra: Partial<LogEvent> = {}) => {
    for (let index = 0; index < count; index++) log({ status: index < failed ? 500 : 200 }, extra);
  };
  return { alerts, running, log, look, pass, requests, jump: (ms: number) => (now += ms), now: () => now };
}

const RATE: AlertSetting = { name: 'errors', kind: 'errorRate', threshold: 10, windowSeconds: 60 };
const P95: AlertSetting = { name: 'slow', kind: 'p95', threshold: 800, windowSeconds: 60 };
const SILENCE: AlertSetting = { name: 'quiet', kind: 'silence', windowSeconds: 120, source: 'worker' };

test('a rate fires above its threshold, not at it, and only from enough requests', () => {
  const h = monitor(RATE);
  h.requests(19, 19);
  assert.deepEqual(h.look(), [], 'too few requests to say');
  h.requests(171, 0);
  assert.deepEqual(h.look(), [], '19 of 190 is 10%, which is not more than 10%');
  h.requests(10, 10);
  const [alert] = h.look();
  assert.equal(alert.name, 'errors');
  assert.equal(alert.value, 14.5);
  assert.equal(alert.since, START);
  assert.equal(alert.serverId, 'api');
  assert.equal(alertText(alert), '15% failing');
  assert.equal(alertDetail(alert), '29 of 200 requests in the last 1m failed: 15%, over 10%.');
});

test('a rate near its threshold does not flicker, and ends when it recovers', () => {
  const h = monitor(RATE);
  h.requests(100, 12);
  assert.equal(h.look().length, 1);
  h.requests(40, 0);
  assert.equal(h.look().length, 1, '8.6% is below the threshold, but not by enough');
  h.requests(20, 0);
  assert.deepEqual(h.look(), [], '7.5% is');
  h.requests(5, 5);
  assert.equal(h.look().length, 1, 'and it fires again above it');
});

test('a rate ends once its requests leave the window', () => {
  const h = monitor(RATE);
  h.requests(30, 30);
  assert.equal(h.look().length, 1);
  assert.equal(h.pass(56).length, 1);
  assert.deepEqual(h.pass(10), []);
  // A rate that goes on failing keeps the time it began.
  h.requests(30, 30);
  const began = h.now();
  h.look();
  h.pass(30);
  h.requests(5, 5);
  assert.equal(h.pass(10)[0].since, began);
});

test('requests are what a rate is of, and without any status, all logs are', () => {
  const h = monitor(RATE);
  h.requests(100, 0);
  // Lines that are no request, even errors, change nothing while there are requests.
  for (let index = 0; index < 50; index++) h.log({}, { level: 'error' });
  assert.deepEqual(h.look(), []);
  const jobs = monitor(RATE);
  for (let index = 0; index < 30; index++) jobs.log({ status: index % 2 }, { level: index < 15 ? 'error' : 'info' });
  const [alert] = jobs.look();
  assert.equal(alert.of, 'log', 'a job’s status of 0 or 1 is no HTTP status');
  assert.equal(alertText(alert), '50% errors');
  assert.equal(alertDetail(alert), '15 of 30 logs in the last 1m are errors: 50%, over 10%.');
});

test('an access line without fields is a request, by the status and duration it says', () => {
  const h = monitor(RATE, P95);
  for (let index = 0; index < 20; index++) h.log({}, { message: 'GET /orders/1 503 1.2 s' });
  assert.deepEqual(
    h.look().map((alert) => [alert.name, alert.value]),
    [
      ['errors', 100],
      ['slow', 1200],
    ],
  );
});

test('a p95 fires over its duration, reads any log with one, and ends with room to spare', () => {
  const h = monitor(P95);
  for (let index = 0; index < 95; index++) h.log({ durationMs: 100 });
  for (let index = 0; index < 5; index++) h.log({ durationMs: 940 });
  const [alert] = h.look();
  assert.equal(alertText(alert), 'p95 940 ms');
  assert.equal(alertDetail(alert), 'The p95 of 100 durations in the last 1m is 940 ms, over 800 ms.');
  for (let index = 0; index < 100; index++) h.log({ durationMs: 700 });
  assert.equal(h.look()[0]?.value, 700, 'over 80% of the threshold it still fires');
  for (let index = 0; index < 4000; index++) h.log({ durationMs: 5 });
  assert.deepEqual(h.look(), []);
});

test('a p95 keeps the newest durations only, however many arrive', () => {
  const h = monitor(P95);
  for (let index = 0; index < MAX_SAMPLES * 2; index++) h.log({ durationMs: 2000 });
  assert.equal(h.look()[0].count, MAX_SAMPLES);
  for (let index = 0; index < MAX_SAMPLES + 7; index++) h.log({ durationMs: 10 });
  assert.deepEqual(h.look(), [], 'in one look');
  h.pass(4);
  for (let index = 0; index < MAX_SAMPLES - 10; index++) h.log({ durationMs: 2000 });
  assert.equal(h.look()[0].count, MAX_SAMPLES, 'and over several, some of the older ones stay');
});

test('silence starts only once the source has logged, and ends with its next line', () => {
  const h = monitor(SILENCE);
  h.log();
  assert.deepEqual(h.pass(300), [], 'another source, and never the worker');
  h.running.add('job');
  h.log({}, { serverId: 'worker', server: 'worker', sessionId: 'job' });
  assert.deepEqual(h.pass(118), []);
  const [alert] = h.pass(4);
  assert.equal(alertText(alert), 'silent for 2m');
  assert.equal(alertDetail(alert), 'Nothing logged for 2m, over 2m.');
  assert.equal(alert.serverId, 'worker');
  assert.equal(alertText(h.pass(60 * 63)[0]), 'silent for 1h 5m');
  // A line ends it whatever time it gives itself.
  h.log({}, { serverId: 'worker', server: 'worker', sessionId: 'job', timestampMs: 0 });
  assert.deepEqual(h.look(), []);
});

test('a run that ended or was stopped is not silent, and the next run starts again', () => {
  const h = monitor(SILENCE);
  const worker = (sessionId: string) => h.log({}, { serverId: 'worker', server: 'worker', sessionId });
  h.running.add('job');
  worker('job');
  h.pass(60);
  h.running.delete('job');
  assert.deepEqual(h.pass(300), [], 'it ended before it was silent long enough');
  h.running.add('job2');
  worker('job2');
  assert.equal(h.pass(130).length, 1);
  h.running.delete('job2');
  assert.deepEqual(h.look(), [], 'and one that is stopped while silent ends its alert');
  h.log({}, { serverId: 'worker', server: 'worker', sessionId: undefined });
  assert.deepEqual(h.pass(300), [], 'a line of no run starts nothing');
});

test('an OpenTelemetry service is never silent, since nothing says that its app was stopped', () => {
  const h = monitor({ ...SILENCE, source: undefined }, { ...RATE, source: 'OTel*' });
  const otel = { serverId: 'otel:api', server: 'OTel · api' };
  h.log({}, otel);
  assert.deepEqual(h.pass(300), []);
  h.requests(40, 40, otel);
  assert.deepEqual(
    h.look().map(({ name }) => name),
    ['errors'],
    'its rates are measured',
  );
});

test('a machine that slept does not wake to a silence', () => {
  const h = monitor(SILENCE);
  h.log({}, { serverId: 'worker', server: 'worker' });
  h.look();
  h.jump(8 * 3_600_000);
  assert.deepEqual(h.look(), []);
  h.jump(-3_600_000);
  assert.deepEqual(h.look(), [], 'nor does a clock set back');
  assert.equal(h.pass(120).length, 1, 'it goes on being measured');
});

test('imports, shared sessions, fetched rows, agents, and a followed file’s backlog raise nothing', () => {
  const h = monitor(RATE, P95, { ...SILENCE, source: undefined });
  h.requests(100, 100, { stream: 'import' });
  h.requests(100, 100, { stream: 'stdout', serverId: 'shared:0a1b2c:api' });
  h.requests(100, 100, { stream: 'remote' });
  h.requests(100, 100, { serverId: 'agent:codex' });
  h.requests(100, 100, { timestampMs: START - 86_400_000 - 1234, stream: 'file', sessionId: 'ended' });
  assert.deepEqual(h.look(), []);
  assert.deepEqual(h.pass(300), []);
  // Within the window a late line counts, and one whose clock runs ahead does.
  h.requests(20, 20, { timestampMs: h.now() - 30_000 });
  assert.equal(h.look().length, 1);
  const ahead = monitor(RATE);
  ahead.requests(20, 20, { timestampMs: START + 7_200_000 });
  assert.equal(ahead.look().length, 1);
});

test('a line that writes UTC without saying so still counts, where local time is ahead of it', () => {
  const real = Date.prototype.getTimezoneOffset;
  Date.prototype.getTimezoneOffset = () => -330;
  try {
    const h = monitor(RATE);
    h.requests(20, 20, { timestampMs: START - 330 * 60_000 });
    const [alert] = h.look();
    assert.ok(alert);
    assert.match(alert.query, /^timestamp:\[2026-12-21T04:30:00\.000Z TO /, 'and is found by the time it gives');
  } finally {
    Date.prototype.getTimezoneOffset = real;
  }
});

test('the search opened finds the logs measured, in every alternative of an OR', () => {
  const h = monitor({ ...RATE, search: 'path:/orders OR "slow query"' });
  const counted = h.log({ status: 500, path: '/orders' });
  for (let index = 0; index < 19; index++) h.log({ status: 500 }, { message: 'a slow query' });
  h.log({ status: 200, path: '/health' });
  h.jump(1500);
  const last = h.log({ status: 500, path: '/orders/2' });
  const [alert] = h.look();
  assert.equal(alert.count, 21, 'what the search does not find is not counted');
  const range = 'timestamp:[2026-12-21T10:00:00.000Z TO 2026-12-21T10:00:01.500Z]';
  assert.equal(alert.query, `path:/orders ${range} OR "slow query" ${range}`);
  assert.equal(matchesQuery(counted, alert.query), true);
  assert.equal(matchesQuery(last, alert.query), true);
  assert.equal(matchesQuery({ ...last, timestampMs: h.now() + 1 }, alert.query), false);
  const long = monitor({ ...RATE, search: Array.from({ length: 12 }, (_, i) => `path:/r${i}`).join(' OR ') });
  for (let index = 0; index < 20; index++) long.log({ status: 500, path: '/r1' });
  assert.equal(
    long.look()[0].query.includes('timestamp:'),
    false,
    'a search with no room for the range keeps its terms',
  );
});

test('a silence opens from its window before the last log, without an end', () => {
  const h = monitor(SILENCE);
  h.log({}, { serverId: 'worker', server: 'worker' });
  h.look();
  assert.equal(h.pass(122)[0].query, 'timestamp:[2026-12-21T09:58:00.000Z TO *]');
});

test('an alert over several sources names them in its search, as it matched them', () => {
  const h = monitor({ ...RATE, source: 'api*' });
  h.requests(20, 20);
  h.requests(20, 20, { serverId: 'terminal:2', server: 'api-2' });
  h.requests(20, 20, { serverId: 'web', server: 'web' });
  const [alert] = h.look();
  assert.equal(alert.count, 40);
  assert.equal(alert.serverId, undefined);
  assert.match(alert.query, /^server:api\* timestamp:/);
  const ids = monitor({ ...RATE, source: 'run:*' });
  ids.requests(10, 10, { serverId: 'run:1', server: 'a' });
  ids.requests(10, 10, { serverId: 'run:2', server: 'b' });
  assert.match(ids.look()[0].query, /^serverId:run:\* timestamp:/);
});

test('clearing forgets what was counted, and changing a rule starts only that one again', () => {
  const h = monitor(RATE, P95);
  for (let index = 0; index < 20; index++) h.log({ status: 500, durationMs: 900 });
  assert.equal(h.look().length, 2);
  h.alerts.setRules(readAlerts([RATE, { ...P95, threshold: 500 }]).rules);
  assert.deepEqual(
    h.look().map((alert) => alert.name),
    ['errors'],
  );
  h.alerts.clear();
  assert.deepEqual(h.look(), []);
  assert.equal(h.alerts.active, true);
  h.alerts.setRules([]);
  assert.equal(h.alerts.active, false);
});

test('more sources than are remembered are still each matched to their rules', () => {
  const h = monitor({ ...RATE, source: 'api' });
  for (let index = 0; index < 1100; index++) h.log({ status: 500 }, { serverId: `s${index}`, server: `s${index}` });
  h.requests(20, 20);
  assert.equal(h.look()[0].count, 20);
});

test('spans of time read in the unit they need', () => {
  assert.deepEqual([45, 60, 90, 120, 3600, 3900, 5400].map(spanText), [
    '45s',
    '1m',
    '1m 30s',
    '2m',
    '1h',
    '1h 5m',
    '1h 30m',
  ]);
  assert.deepEqual(
    ['45s', '1m', '1m 30s', '1h 5m', '90', ' 2M ', '1h'].map(spanSeconds),
    [45, 60, 90, 3900, 90, 120, 3600],
  );
  assert.deepEqual(['', 'soon', '2 minutes', '-5', '1.5m'].map(spanSeconds), Array(5).fill(undefined));
});
