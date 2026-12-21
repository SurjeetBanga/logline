import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ageText, plural, shortCount } from './counts';

test('a count is said in full with its word, or short enough for a status bar', () => {
  assert.equal(plural(1, 'event'), '1 event');
  assert.equal(plural(1204, 'event'), `${(1204).toLocaleString()} events`);
  assert.equal(plural(2, 'match', 'matches'), '2 matches');
  assert.deepEqual(
    [
      0, 128, 999.4, 999.6, 1200, 9_949, 9_999, 48_000, 256_000, 999_499, 999_500, 1_300_000, 44_000_000, 371_200_000,
      1_020_000_000,
    ].map(shortCount),
    ['0', '128', '999', '1.0k', '1.2k', '9.9k', '10k', '48k', '256k', '999k', '1.0M', '1.3M', '44.0M', '371M', '1.02B'],
  );
});

test('an age is coarse and never negative', () => {
  const now = Date.UTC(2026, 0, 15, 12);
  const [minute, hour, day] = [60_000, 3_600_000, 86_400_000];
  assert.deepEqual(
    [
      now,
      now + hour,
      now - minute + 1,
      now - minute,
      now - 59 * minute,
      now - hour,
      now - 23 * hour,
      now - 3 * day - hour,
    ].map((at) => ageText(at, now)),
    ['now', 'now', 'now', '1m', '59m', '1h', '23h', '3d'],
  );
});
