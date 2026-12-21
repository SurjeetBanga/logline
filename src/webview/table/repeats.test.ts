import assert from 'node:assert/strict';
import test from 'node:test';
import type { LogEvent } from '../../core/types';
import { collapseRepeats, formatSince, timesSincePrevious } from './repeats';

const row = (id: number, message: string, timestampMs = id * 1000, extra: Partial<LogEvent> = {}): LogEvent => ({
  id,
  message,
  level: 'info',
  timestampMs,
  serverId: 'api',
  ...extra,
});

test('consecutive rows with the same message, level, and source fold into their newest', () => {
  const rows = [
    row(1, 'start'),
    row(2, 'GET /health 200'),
    row(3, 'GET /health 200'),
    row(4, 'GET /health 200'),
    row(5, 'GET /health 200', 5000, { level: 'warn' }),
    row(6, 'GET /health 200', 6000, { serverId: 'web' }),
    row(7, 'done'),
  ];
  const { rows: shown, repeats } = collapseRepeats(rows);
  assert.deepEqual(
    shown.map((event) => event.id),
    [1, 4, 5, 6, 7],
  );
  assert.deepEqual(repeats.get(4), {
    count: 3,
    firstMs: 2000,
    lastMs: 4000,
    key: 'info\u0000api\u0000\u0000GET /health 200\u0000\u0000',
    firstId: 2,
  });
  assert.equal(repeats.size, 1);
  // Newest first, the run is still shown by its newest row.
  assert.deepEqual(
    collapseRepeats([...rows].reverse()).rows.map((event) => event.id),
    [7, 6, 5, 4, 1],
  );
});

test('rows that differ in a column, in their run, or past where the message is cut are not repeats', () => {
  const ids = (...rows: LogEvent[]) => collapseRepeats(rows).rows.map((event) => event.id);
  const done = (id: number, extra: Partial<LogEvent>) => row(id, 'request completed', id * 1000, extra);
  assert.deepEqual(ids(done(1, { fields: { status: 200 } }), done(2, { fields: { status: 404 } })), [1, 2]);
  assert.deepEqual(ids(done(1, { fields: { status: 200 } }), done(2, { fields: { status: 200 } })), [2]);
  assert.deepEqual(ids(done(1, { sessionId: 'a' }), done(2, { sessionId: 'b' })), [1, 2]);
  assert.deepEqual(ids(row(1, 'x'.repeat(512)), row(2, 'x'.repeat(512))), [1, 2]);
});

test('a run with the open row, or a picked one, is shown by it', () => {
  const rows = [row(1, 'tick'), row(2, 'tick'), row(3, 'tick'), row(4, 'done')];
  const { rows: shown, repeats } = collapseRepeats(rows, new Set(), [2, 1]);
  assert.deepEqual(
    shown.map((event) => event.id),
    [2, 4],
  );
  assert.deepEqual([repeats.get(2)?.count, repeats.get(2)?.lastMs], [3, 3000]);
});

test('a page without repeats comes back as it was, and an expanded run shows each row', () => {
  const rows = [row(1, 'a'), row(2, 'b'), row(3, 'a')];
  assert.equal(collapseRepeats(rows).rows, rows);
  const repeated = [row(1, 'x'), row(2, 'x'), row(3, 'y')];
  const { repeats } = collapseRepeats(repeated);
  const expanded = collapseRepeats(repeated, new Set([repeats.get(2)!.key]));
  assert.deepEqual(
    expanded.rows.map((event) => event.id),
    [1, 2, 3],
  );
  assert.equal(expanded.repeats.size, 0);
});

test('each row has the time since the row before, and a folded run the time before its first row', () => {
  const rows = [row(1, 'start', 1000), row(2, 'tick', 1500), row(3, 'tick', 1600), row(4, 'done', 4600)];
  assert.deepEqual(
    [...timesSincePrevious(rows, new Map())],
    [
      [2, 500],
      [3, 100],
      [4, 3000],
    ],
  );
  const { repeats } = collapseRepeats(rows);
  const since = timesSincePrevious(rows, repeats);
  assert.equal(since.get(3), 500, 'the run shown by row 3 follows row 1 by 500 ms');
  assert.equal(since.has(1), false, 'the oldest row on the page has nothing before it');
  const first = collapseRepeats([row(1, 'tick'), row(2, 'tick'), row(3, 'x')]);
  assert.equal(timesSincePrevious([row(1, 'tick'), row(2, 'tick'), row(3, 'x')], first.repeats).has(2), false);
});

test('gaps are short: milliseconds, seconds, then minutes, hours, and days', () => {
  assert.equal(formatSince(2), '+2 ms');
  assert.equal(formatSince(999.6), '+1000 ms');
  assert.equal(formatSince(1204), '+1.204 s');
  assert.equal(formatSince(1500), '+1.5 s');
  assert.equal(formatSince(5000), '+5 s');
  assert.equal(formatSince(192000), '+3 m 12 s');
  assert.equal(formatSince(3840000), '+1 h 4 m');
  assert.equal(formatSince(90000000), '+1 d 1 h');
});
