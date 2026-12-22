import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeQuery, completionTarget } from '../../core/query/query-completion';
import { stageSuggestions } from './suggestions';

const FIELDS = ['durationMs', 'path', 'service'];
const suggest = (input: string, fields = FIELDS) =>
  stageSuggestions(completionTarget(input), completeQuery(input, fields, []));

test('after a | each function comes with what it does', () => {
  assert.deepEqual(
    suggest('level:error | ').map(({ label, detail }) => [label, detail]),
    [
      ['count', 'How many logs'],
      ['sum( )', 'Total of a field'],
      ['avg( )', 'Average of a field'],
      ['min( )', 'Smallest value'],
      ['max( )', 'Largest value'],
      ['p50( )', 'Half are at or below'],
      ['p95( )', '95% are at or below'],
      ['p99( )', '99% are at or below'],
    ],
  );
  assert.deepEqual(
    suggest('| p', ['path']).map(({ value }) => value),
    ['| p50(', '| p95(', '| p99(', '| path:'],
    'a word typed after it can still be a field to search',
  );
});

test('each part picked leads to the next, until the last field is one to apply', () => {
  const pick = (input: string, label: string) => suggest(input).find((item) => item.label === label)!;
  let item = pick('| ', 'p95( )');
  assert.deepEqual([item.value, item.unfinished], ['| p95(', true]);
  item = pick(item.value, 'durationMs');
  assert.deepEqual([item.value, item.unfinished], ['| p95(durationMs) ', true]);
  item = pick(item.value, 'by');
  assert.deepEqual([item.value, item.unfinished, item.detail], ['| p95(durationMs) by ', true, 'Group by a field']);
  item = pick(item.value, 'service');
  assert.deepEqual([item.value, item.unfinished], ['| p95(durationMs) by service', undefined]);
  assert.deepEqual(pick('| ', 'count').value, '| count ', 'by can follow it');
});

test('outside a summary, suggestions stay as they come', () => {
  assert.deepEqual(suggest('ser'), [{ value: 'durationMs:' }, { value: 'path:' }, { value: 'service:' }]);
});
