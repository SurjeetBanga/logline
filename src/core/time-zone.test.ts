import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSetting } from './settings';
import { clockIn, normalizeTimeZone, zoneOption, zoneSuffix } from './time-zone';

test('the timezone setting takes local, utc, or any IANA zone', () => {
  assert.equal(normalizeTimeZone('local'), 'local');
  assert.equal(normalizeTimeZone('UTC'), 'utc');
  assert.equal(normalizeTimeZone('America/New_York'), 'America/New_York');
  assert.equal(normalizeTimeZone(' Asia/Kolkata '), 'Asia/Kolkata');
  assert.equal(normalizeTimeZone('Mars/Olympus_Mons'), undefined);
  assert.equal(normalizeTimeZone(''), undefined);
  assert.equal(normalizeTimeZone(3), undefined);
  assert.equal(normalizeSetting('timezone', 'Europe/Berlin', 'local'), 'Europe/Berlin');
  assert.equal(normalizeSetting('timezone', 'nowhere', 'local'), 'local');
});

test('times are told in the zone the setting names', () => {
  const ms = Date.parse('2026-12-20T15:04:05Z');
  assert.equal(clockIn(ms, 'utc'), '15:04:05');
  assert.equal(clockIn(ms, 'America/New_York'), '10:04:05');
  assert.equal(clockIn(ms, 'Asia/Kolkata'), '20:34:05');
  assert.deepEqual(zoneOption('local'), {});
  assert.deepEqual(zoneOption('utc'), { timeZone: 'UTC' });
  assert.deepEqual(zoneOption('Europe/London'), { timeZone: 'Europe/London' });
  assert.equal(zoneSuffix(ms, 'local'), '');
  assert.equal(zoneSuffix(ms, 'utc'), ' UTC');
  assert.equal(zoneSuffix(ms, 'America/New_York'), ' EST');
});
