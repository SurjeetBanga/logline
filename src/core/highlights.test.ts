import assert from 'node:assert/strict';
import { test } from 'node:test';
import { highlighter, highlightsUseChanges } from './highlights';
import type { LogEvent } from './types';

const event = (message: string, level = 'info'): LogEvent => ({
  id: 1,
  level,
  message,
  timestamp: '12:00',
  stream: 'stdout',
  fields: {},
});

test('a row takes the first rule that matches it', () => {
  const of = highlighter(['level:error', 'timeout', 'level:error timeout'])!;
  assert.equal(of(event('a timeout', 'error')), 0);
  assert.equal(of(event('a timeout')), 1);
  assert.equal(of(event('fine')), undefined);
});

test('no rules means nothing to compute, and a query that does not parse matches nothing', () => {
  assert.equal(highlighter(undefined), undefined);
  assert.equal(highlighter([]), undefined);
  const of = highlighter(['/(?<=a)b/', 'ok'])!;
  assert.equal(of(event('ab ok')), 1);
});

test('only the first eight rules count', () => {
  const rules = Array.from({ length: 12 }, (_, index) => `word${index}`);
  const of = highlighter(rules)!;
  assert.equal(of(event('word7')), 7);
  assert.equal(of(event('word9')), undefined);
});

test('a changed: rule follows the change scope and is told apart', () => {
  const scope = { version: '1', matches: (e: LogEvent) => e.message === 'edited' };
  const of = highlighter(['changed:true'], scope)!;
  assert.equal(of(event('edited')), 0);
  assert.equal(of(event('other')), undefined);
  assert.equal(highlightsUseChanges(['changed:true']), true);
  assert.equal(highlightsUseChanges(['error', '/(?<=a)b/']), false);
  assert.equal(highlightsUseChanges(undefined), false);
});

test('a value rule matches rows whose field equals the value exactly, beside search rules', () => {
  const withFields = (fields: LogEvent['fields']): LogEvent => ({ ...event('x'), fields });
  const of = highlighter([{ field: 'requestId', value: 'abc' }, 'level:error', { field: 'status', value: '200' }])!;
  assert.equal(of(withFields({ requestId: 'abc' })), 0);
  assert.equal(of(withFields({ requestId: 'abcd' })), undefined);
  assert.equal(of(withFields({ requestId: 'ABC' })), undefined);
  assert.equal(of({ ...withFields({ requestId: 'zzz' }), level: 'error' }), 1);
  assert.equal(of(withFields({ status: 200 })), 2);
  assert.equal(of(withFields({})), undefined);
  assert.equal(highlightsUseChanges([{ field: 'a', value: 'b' }]), false);
});

test('a rule from a search with a summary colors what its filters match, and a summary alone nothing', () => {
  const of = highlighter(['| count', 'level:error | count by route', '| median(x)'])!;
  assert.equal(of(event('fine')), undefined);
  assert.equal(of(event('failed', 'error')), 1);
  assert.equal(highlightsUseChanges(['changed:true | count']), true);
});
