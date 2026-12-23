import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Minute } from '../../core/connections/connection-activity';
import { across, drawLine, worstMinute } from './line';

const hour = (read: Record<number, Minute>): Minute[] => Array.from({ length: 60 }, (_, index) => read[index] ?? null);

test('a line is broken where nothing was read, and says where', () => {
  const nothing = drawLine(hour({}));
  assert.deepEqual([nothing.line, nothing.end], ['', undefined]);
  assert.deepEqual(nothing.gaps, [{ left: 0, right: 100, top: 50 }]);
  const line = drawLine(hour({ 10: [4, 0], 11: [2, 0], 30: [0, 0] }));
  assert.equal(line.line.match(/M/g)?.length, 2, 'two stretches');
  assert.deepEqual(
    line.gaps.map(({ left, right }) => [left, right]),
    [
      [0, across(10)],
      [across(11), across(30)],
      [across(30), 100],
    ],
  );
  assert.equal(line.gaps[2].top, 98, 'a dotted line goes on from where the line ended');
  assert.deepEqual(line.end, { left: across(30), top: 98 });
  assert.equal(line.area.match(/Z/g)?.length, 1, 'a minute on its own has no area');
  assert.equal(drawLine(Array.from({ length: 60 }, () => [1, 0] as Minute)).gaps.length, 0);
});

test('minutes with errors side by side are a red stretch, and one on its own a dot', () => {
  const line = drawLine(hour({ 0: [5, 0], 1: [5, 2], 2: [5, 1], 3: [5, 0], 4: [10, 1], 5: [5, 0] }));
  assert.equal(line.errors.match(/M/g)?.length, 1);
  assert.equal(line.errorArea.match(/Z/g)?.length, 1);
  assert.deepEqual(line.lone, [{ left: across(4), top: 4 }]);
});

test('an opened connection starts at its worst minute, else its newest', () => {
  assert.equal(worstMinute(hour({})), -1);
  assert.equal(worstMinute(hour({ 3: [1, 0], 9: [1, 0] })), 9);
  assert.equal(worstMinute(hour({ 3: [1, 1], 5: [9, 4], 9: [1, 0] })), 5);
});
