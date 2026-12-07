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
