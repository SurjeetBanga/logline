import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findGaps, median } from './analysis-gaps';
import { analyzeEvents } from './log-analysis';
import type { LogEvent } from './types';

const start = Date.parse('2026-10-04T12:00:00Z');
/** Times a second apart from `start`, `count` of them, from `offset` seconds in. */
const seconds = (count: number, offset = 0) => Array.from({ length: count }, (_, i) => start + (offset + i) * 1000);

test('no logs, or one, have no gaps', () => {
  assert.deepEqual(findGaps([]), []);
  assert.deepEqual(findGaps([start]), []);
  assert.deepEqual(findGaps(new Float64Array([start, start])), []);
});

test('evenly spaced logs have no gaps, however far apart', () => {
  assert.deepEqual(findGaps(seconds(200)), []);
  // A minute apart: each spacing is the median, not ten times it.
  assert.deepEqual(findGaps(Array.from({ length: 50 }, (_, i) => start + i * 60_000)), []);
});

test('a silence longer than ten times the usual spacing, and than five seconds, is a gap', () => {
  const times = [...seconds(60), ...seconds(60, 102)];
  assert.deepEqual(findGaps(times), [{ from: start + 59_000, to: start + 102_000, durationMs: 43_000 }]);
  // Logs a tenth of a second apart: a silence of 3 s is long for them, but under five seconds.
  const fast = Array.from({ length: 100 }, (_, i) => start + i * 100);
  assert.deepEqual(findGaps([...fast, start + 12_900]), []);
  assert.equal(findGaps([...fast, start + 15_000]).length, 1);
  // Logs 2 s apart: a silence of 15 s is under ten times their spacing.
  const slow = Array.from({ length: 100 }, (_, i) => start + i * 2000);
  assert.deepEqual(findGaps([...slow, start + 213_000]), []);
  assert.equal(findGaps([...slow, start + 230_000]).length, 1);
});

test('the five longest gaps are listed, longest first', () => {
  const times: number[] = [];
  let at = start;
  for (let gap = 1; gap <= 8; gap++) {
    for (let i = 0; i < 30; i++) times.push((at += 1000));
    at += gap * 10_000;
  }
  const gaps = findGaps(times);
  assert.deepEqual(
    gaps.map((gap) => gap.durationMs),
    [71_000, 61_000, 51_000, 41_000, 31_000],
  );
  for (const gap of gaps) assert.equal(gap.to - gap.from, gap.durationMs);
});

test('times outside the range make no gap', () => {
  const times = [start - 3_600_000, ...seconds(100), start + 7_200_000];
  assert.deepEqual(findGaps(times, start, start + 99_000), []);
  // Without the range, the far-off times are silences of an hour and two.
  assert.equal(findGaps(times).length, 2);
});

test('the median is found without sorting, for odd and even counts and repeated values', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const length of [1, 2, 3, 10, 101, 1000]) {
    const values = Float64Array.from({ length }, () => Math.floor(random() * 50));
    const sorted = Float64Array.from(values).sort();
    assert.equal(median(values), sorted[length >> 1], `${length} values`);
  }
  assert.equal(median(new Float64Array(9).fill(4)), 4);
});

test('analysis lists the gaps in its range, and none when there are none', () => {
  let id = 0;
  const event = (timestampMs: number): LogEvent => ({
    id: ++id,
    level: 'info',
    message: 'tick',
    raw: 'tick',
    timestamp: '',
    timestampMs,
    fields: {},
  });
  const steady = analyzeEvents(seconds(100).map(event));
  assert.equal(steady.gaps, undefined, 'a result without gaps leaves them out');
  const stalled = analyzeEvents([...seconds(50), ...seconds(50, 92)].map(event));
  assert.deepEqual(stalled.gaps, [{ from: start + 49_000, to: start + 92_000, durationMs: 43_000 }]);
  // Zoomed to a window: only the silences inside it.
  const zoomed = analyzeEvents([...seconds(50), ...seconds(50, 92)].map(event), {
    from: start + 95_000,
    to: start + 141_000,
  });
  assert.equal(zoomed.gaps, undefined);
});
