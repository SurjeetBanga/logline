import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Settings } from '../core/settings';
import { usageHistory } from './costs';

test('usage is read back over the month unless the setting names another of its choices', () => {
  const read = (value?: unknown) =>
    usageHistory({
      get: <T>(_key: string, fallback: T) => (value === undefined ? fallback : (value as T)),
    } as Settings);
  assert.equal(read(), 'month');
  assert.equal(read('today'), 'today');
  assert.equal(read('30days'), '30days');
  assert.equal(read('365days'), 'month');
  assert.equal(read(7), 'month');
});
