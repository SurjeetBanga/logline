import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayText } from './display-text';

test('displayText keeps strings and numbers and never prints [object Object]', () => {
  assert.equal(displayText('a'), 'a');
  assert.equal(displayText(12), '12');
  assert.equal(displayText(false), 'false');
  assert.equal(displayText(10n), '10');
  assert.equal(displayText(undefined), '');
  assert.equal(displayText(null, 'x'), 'x');
  assert.equal(displayText({ a: 1 }), '{"a":1}');
  assert.equal(displayText([1, 'b']), '[1,"b"]');
  assert.equal(
    displayText(() => 1, 'fn'),
    'fn',
  );
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(displayText(loop, 'cycle'), 'cycle');
});
