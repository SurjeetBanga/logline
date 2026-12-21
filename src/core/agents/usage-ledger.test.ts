import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dayBefore,
  dayKey,
  DayNames,
  dayStart,
  periodStart,
  periodTotals,
  UsageLedger,
  windowStart,
} from './usage-ledger';

/** Runs `check` as if the computer were in another time zone. */
function inZone(zone: string, check: () => void): void {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    check();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}
const spent = (input: number, output = 0) => ({ input, output });

test('a day is named by its local date, up to its last millisecond', () => {
  assert.equal(dayKey(new Date(2026, 0, 5, 0, 0, 0, 0).getTime()), '2026-01-05');
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59, 59, 999).getTime()), '2026-01-05');
  assert.equal(dayKey(new Date(2026, 11, 31, 12).getTime()), '2026-12-31');
});

test('days are counted back on the calendar, over months, years, and clock changes', () => {
  assert.equal(dayBefore(new Date(2026, 2, 1, 9).getTime(), 1), '2026-02-28');
  assert.equal(dayBefore(new Date(2026, 0, 3, 9).getTime(), 6), '2025-12-28');
  inZone('America/New_York', () => {
    // 8 March 2026 lasts 23 hours there, and 1 November 25.
    assert.equal(dayBefore(new Date(2026, 2, 9, 0, 30).getTime(), 1), '2026-03-08');
    assert.equal(dayBefore(new Date(2026, 2, 9, 0, 30).getTime(), 2), '2026-03-07');
    assert.equal(dayBefore(new Date(2026, 10, 1, 23, 30).getTime(), 1), '2026-10-31');
    assert.equal(dayBefore(new Date(2026, 10, 2, 0, 30).getTime(), 1), '2026-11-01');
  });
});

test('a moment falls on the day of the zone the computer is in', () => {
  const at = Date.UTC(2026, 11, 20, 3);
  inZone('America/New_York', () => assert.equal(dayKey(at), '2026-12-19'));
  inZone('Asia/Kolkata', () => assert.equal(dayKey(at), '2026-12-20'));
});

test('the ledger sums the files from a day on, by model', () => {
  const ledger = new UsageLedger();
  ledger.add('a', '2026-12-18', 11, 'opus', spent(10, 1));
  ledger.add('a', '2026-12-20', 22, 'opus', spent(20, 2));
  ledger.add('b', '2026-12-20', 33, 'gpt', spent(30, 3));
  // Tokens without a breakdown count, but cannot be priced.
  ledger.add('b', '2026-12-20', 5);
  const model = (input: number, output: number) => ({ input, output, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 });
  assert.deepEqual(ledger.total('2026-12-20'), { tokens: 60, models: { opus: model(20, 2), gpt: model(30, 3) } });
  assert.deepEqual(ledger.total('2026-12-01'), { tokens: 71, models: { opus: model(30, 3), gpt: model(30, 3) } });
  // What it returns is a sum of its own: changing it leaves the ledger alone.
  ledger.total('2026-12-01').models.opus.input = 0;
  assert.equal(ledger.total('2026-12-01').models.opus.input, 30);
  ledger.forget('b');
  assert.equal(ledger.total('2026-12-01').tokens, 33);
  ledger.prune('2026-12-19');
  assert.equal(ledger.total('2026-12-01').tokens, 22);
  ledger.prune('2026-12-21');
  assert.deepEqual(ledger.total('2026-12-01'), { tokens: 0, models: {} });
});

const on = (month: number, day: number) => new Date(2026, month - 1, day, 15).getTime();

test('history reaches back to the first of the month, and at least 7 or 30 days', () => {
  const start = (history: 'today' | 'month' | '30days', now: number) => windowStart({ history, monthStart: 1 }, now);
  assert.equal(start('today', on(12, 20)), '2026-12-20');
  assert.equal(start('month', on(12, 20)), '2026-12-01');
  // Early in a month the last 7 days begin before it.
  assert.equal(start('month', on(12, 3)), '2026-11-27');
  assert.equal(start('30days', on(12, 20)), '2026-11-21');
  // The 31st is a day further from the first than 30 days reach.
  assert.equal(start('30days', on(12, 31)), '2026-12-01');
  assert.equal(dayStart('2026-12-01'), new Date(2026, 11, 1).getTime());
});

test('a month may start on the day a billing cycle does', () => {
  assert.equal(periodStart('month', on(12, 20), 15), '2026-12-15');
  assert.equal(periodStart('month', on(12, 15), 15), '2026-12-15');
  assert.equal(periodStart('month', on(12, 14), 15), '2026-11-15');
  assert.equal(periodStart('month', on(1, 3), 28), '2025-12-28');
  assert.equal(windowStart({ history: 'month', monthStart: 15 }, on(12, 14)), '2026-11-15');
});

test('days add up over each period, without those still being read', () => {
  const ledger = new UsageLedger();
  ledger.add('a', '2026-11-25', 1000, 'opus', spent(1000));
  ledger.add('a', '2026-12-02', 100, 'opus', spent(100));
  ledger.add('b', '2026-12-16', 10, 'opus', spent(10));
  ledger.add('b', '2026-12-20', 1, 'opus', spent(1));
  const tokens = (history: 'today' | 'month' | '30days', newest?: number) =>
    Object.fromEntries(
      Object.entries(
        periodTotals(
          ledger.byDay(),
          { history, monthStart: 1 },
          on(12, 20),
          newest === undefined ? undefined : { newest, share: 0.5 },
        ),
      ).map(([period, total]) => [period, total.tokens]),
    );
  assert.deepEqual(tokens('today'), { today: 1 });
  assert.deepEqual(tokens('month'), { today: 1, week: 11, month: 111 });
  assert.deepEqual(tokens('30days'), { today: 1, week: 11, month: 111, '30days': 1111 });
  assert.equal(ledger.byDay()['2026-12-16'].models.opus.input, 10);
  // A file of the 10th is unread: the last 7 days are whole, the month is not.
  assert.deepEqual(tokens('30days', on(12, 10)), { today: 1, week: 11 });
  assert.deepEqual(tokens('month', on(12, 20)), { today: 1 });
});

test("a file's days can be saved and restored, without those before a day", () => {
  const ledger = new UsageLedger();
  ledger.add('a', '2026-12-18', 11, 'opus', spent(10, 1));
  ledger.add('a', '2026-12-20', 22, 'opus', spent(20, 2));
  const saved = JSON.parse(JSON.stringify(ledger.days('a')));
  assert.deepEqual(Object.keys(saved), ['2026-12-18', '2026-12-20']);
  assert.deepEqual(ledger.days('b'), {});
  const restarted = new UsageLedger();
  restarted.restore('a', saved, '2026-12-19');
  assert.deepEqual(restarted.total('2026-12-01'), ledger.total('2026-12-19'));
});

test('days are named alike whether or not the last one is remembered, whatever order they come in', () => {
  inZone('America/New_York', () => {
    const names = new DayNames();
    // Over a day of 23 hours, forwards and back, with the first and last moment of each.
    const start = new Date(2026, 2, 7).getTime();
    const times = Array.from({ length: 24 * 4 }, (_, hour) => [start + hour * 3600_000 - 1, start + hour * 3600_000]);
    for (const at of [...times.flat(), ...times.flat().reverse()]) assert.equal(names.of(at), dayKey(at));
  });
});
