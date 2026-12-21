import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Settings } from '../core/settings';
import { usageWindow } from './costs';

test('usage is read back over the calendar month unless the settings say otherwise', () => {
  const read = (history?: unknown, monthStartDay?: unknown) => {
    const values: Record<string, unknown> = { 'aiUsage.history': history, 'aiUsage.monthStartDay': monthStartDay };
    return usageWindow({ get: <T>(key: string, fallback: T) => (values[key] ?? fallback) as T } as Settings);
  };
  assert.deepEqual(read(), { history: 'month', monthStart: 1 });
  assert.deepEqual(read('today', 15), { history: 'today', monthStart: 15 });
  assert.deepEqual(read('30days', 28), { history: '30days', monthStart: 28 });
  for (const wrong of ['365days', 7]) assert.equal(read(wrong).history, 'month');
  for (const wrong of [0, 29, 1.5, '15']) assert.equal(read('month', wrong).monthStart, 1);
});
