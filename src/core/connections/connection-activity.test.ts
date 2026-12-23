import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LogEvent } from '../types';
import {
  failedJobs,
  firstMinute,
  JOB_LIST,
  minuteActivity,
  minuteLogs,
  MINUTE_LOGS,
  MINUTE_MS,
  type ReadSpan,
} from './connection-activity';

const NOW = Date.parse('2026-12-22T14:30:30Z');
const FIRST = firstMinute(NOW);
const at = (minute: number, seconds = 0) => FIRST + minute * MINUTE_MS + seconds * 1000;
let id = 0;
const log = (sessionId: string, timestampMs: number, extra: Partial<LogEvent> = {}) =>
  ({ id: ++id, sessionId, timestampMs, level: 'info', message: `m${id}`, ...extra }) as LogEvent;
const span = (sessionId: string, from: number, to: number, kept: number, filter?: string): ReadSpan => ({
  sessionId,
  fromMs: at(from),
  toMs: to >= 60 ? NOW : at(to),
  kept,
  ...(filter ? { filter } : {}),
});

test('the last 60 minutes end with the one now is in, and unread ones are not zero', () => {
  assert.equal(new Date(FIRST).toISOString(), '2026-12-22T13:31:00.000Z');
  const events = [log('a', at(50)), log('a', at(50, 59), { level: 'error' }), log('a', at(59), { level: 'fatal' })];
  const { fromMs, minutes, filter } = minuteActivity(events, [span('a', 45, 60, 3)], NOW);
  assert.equal(fromMs, FIRST);
  assert.equal(minutes.length, 60);
  assert.equal(minutes[44], null, 'not read');
  assert.deepEqual(
    [minutes[45], minutes[50], minutes[59]],
    [
      [0, 0],
      [2, 1],
      [1, 1],
    ],
  );
  assert.equal(filter, undefined);
  assert.ok(minuteActivity(events, [], NOW).minutes.every((minute) => minute === null));
});

test('a minute read twice is counted once, from every log rather than a search', () => {
  const events = [log('all', at(10)), log('all', at(10, 5)), log('search', at(10, 5)), log('search', at(20))];
  const spans = [span('all', 0, 15, 2), span('search', 0, 60, 2, 'level:error')];
  const { minutes, filter } = minuteActivity(events, spans, NOW);
  assert.deepEqual(
    [minutes[10], minutes[20]],
    [
      [2, 0],
      [1, 0],
    ],
  );
  assert.equal(filter, 'level:error', 'most of the hour is only the matches');
  // Read again, it is counted from the newer read.
  const again = minuteActivity([...events, log('new', at(10))], [...spans, span('new', 0, 60, 1)], NOW);
  assert.deepEqual(again.minutes[10], [1, 0]);
  assert.equal(again.filter, undefined);
});

test('a read whose oldest logs were dropped counts only as far back as they are held', () => {
  const { minutes } = minuteActivity([log('a', at(30))], [span('a', 0, 60, 5)], NOW);
  assert.equal(minutes[29], null);
  assert.deepEqual(minutes[30], [1, 0]);
  // Cleared logs leave the time unread; a read that found nothing still says there was nothing.
  assert.equal(minuteActivity([], [span('a', 0, 60, 5)], NOW).minutes[30], null);
  assert.deepEqual(minuteActivity([], [span('a', 0, 60, 0)], NOW).minutes[30], [0, 0]);
});

test('the logs of a minute are newest first, in the run they came from, up to a limit', () => {
  const events = Array.from({ length: MINUTE_LOGS + 10 }, (_, index) => log('a', at(5) + index));
  const minute = minuteLogs([...events, log('a', at(6)), log('b', at(5))], [span('a', 0, 60, 61)], at(5), NOW);
  assert.equal(minute.sessionId, 'a');
  assert.equal(minute.total, MINUTE_LOGS + 10);
  assert.equal(minute.logs.length, MINUTE_LOGS);
  assert.equal(minute.logs[0].timestampMs, at(5) + MINUTE_LOGS + 9);
  assert.deepEqual(minuteLogs(events, [span('a', 20, 60, 60)], at(5), NOW).total, 0);
});

test('failed jobs are one a job of a run, with its last error', () => {
  const job = (run: number, name: string, second: number, level: string, message: string) =>
    log('ci', at(40, second), { level, message, fields: { run, job: name } });
  const events = [
    job(7, 'test', 1, 'info', 'npm test'),
    job(7, 'test', 2, 'error', '2 tests failed'),
    job(7, 'test', 3, 'info', 'cleaning up'),
    job(8, 'test', 30, 'info', 'exit code 1'),
    log('ci', at(41)),
  ];
  assert.deepEqual(failedJobs(events), [
    { atMs: at(40, 30), name: 'test, run 8', message: 'exit code 1' },
    { atMs: at(40, 3), name: 'test, run 7', message: '2 tests failed' },
  ]);
  const many = Array.from({ length: JOB_LIST + 5 }, (_, run) => job(run, 'build', 0, 'error', 'no'));
  assert.equal(failedJobs(many).length, JOB_LIST);
});
