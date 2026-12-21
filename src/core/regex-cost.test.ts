import assert from 'node:assert/strict';
import test from 'node:test';
import { NATIVE_STEPS, nativeAffordable, regexCost } from './regex-cost';

test('a repeat that cannot give back what follows it can start with costs no more than the characters it read', () => {
  const orders =
    '^(?<time>\\S+ \\S+) (?<level>\\w+)\\s+\\[(?<thread>[^\\]]+)\\] (?<logger>\\S+) - (?<message>.*?)(?: in (?<durationMs>\\d+) ms)?$';
  assert.deepEqual(regexCost(orders, 'u'), { ways: 2, free: 1 }, 'only the message can stop anywhere');
  assert.deepEqual(regexCost('status=(?<status>\\d+)', 'u'), { ways: 1, free: 0 });
  assert.deepEqual(regexCost('^(?<time>\\d{4}-\\d{2}-\\d{2}) (?<message>.*)$', 'u'), { ways: 1, free: 0 });
  assert.deepEqual(regexCost('(?<level>INFO|WARN|ERROR) (?<message>.*)', 'u'), { ways: 3, free: 0 });
  assert.deepEqual(regexCost('(?<a>\\w+)\\s?(?<b>\\w+)', 'u'), { ways: 2, free: 1 }, 'through what may be empty');
  assert.deepEqual(regexCost('^(?<a>.*)(?<b>.*)x', 'u'), { ways: 1, free: 2 });
  assert.deepEqual(regexCost('(?<x>(?:ab){2})c', 'u'), { ways: 1, free: 0 });
  assert.deepEqual(regexCost('(?<name>é+)é', 'u'), { ways: 1, free: 1 }, 'characters past ASCII may be the same');
});

test('a repeat of anything longer than a character, or a pattern the reader does not know, has no bound', () => {
  for (const pattern of ['(?<a>(a+)+)b', '^(?:(a+)+$|.*)', '(?:ab)+', '(?<a>x)\\1', '(?<=a)b', '(?:a|b){1,99}'])
    assert.equal(regexCost(pattern, 'u'), undefined, pattern);
});

test('a native run is affordable while its steps, for the text left, stay within the limit', () => {
  const linear = { ways: 3, free: 0 };
  const quadratic = { ways: 2, free: 1 };
  assert.equal(nativeAffordable(linear, 8192), true);
  assert.equal(nativeAffordable(quadratic, 200), true);
  assert.equal(nativeAffordable(quadratic, Math.floor(Math.sqrt(NATIVE_STEPS / 2))), true);
  assert.equal(nativeAffordable(quadratic, 8192), false);
  assert.equal(nativeAffordable(undefined, 1), false);
});
