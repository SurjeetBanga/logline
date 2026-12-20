import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseViewRequest } from './messages';

test('parsing-rule requests need a rule with a name and a pattern, and bound the rest', () => {
  const rule = { name: 'orders', pattern: '^(?<n>\\d+)$', source: 'api', levels: { error: ['E'] }, extra: 1 };
  assert.deepEqual(parseViewRequest({ type: 'parserPreview', rule, sample: 'x'.repeat(10000), serverId: 's1' }), {
    type: 'parserPreview',
    rule: { name: 'orders', pattern: '^(?<n>\\d+)$', source: 'api', levels: { error: ['E'] } },
    sample: 'x'.repeat(8192),
    serverId: 's1',
  });
  assert.deepEqual(parseViewRequest({ type: 'saveParser', rule }), {
    type: 'saveParser',
    rule: { name: 'orders', pattern: '^(?<n>\\d+)$', source: 'api', levels: { error: ['E'] } },
  });
  for (const bad of [
    { type: 'saveParser' },
    { type: 'saveParser', rule: { name: 'x' } },
    { type: 'saveParser', rule: { name: 'x'.repeat(121), pattern: '(?<a>.)' } },
    { type: 'saveParser', rule: { name: 'x', pattern: 'x'.repeat(4001) } },
    { type: 'parserForSite' },
    { type: 'parserForSite', siteId: '' },
  ])
    assert.equal(parseViewRequest(bad), undefined, JSON.stringify(bad).slice(0, 80));
  assert.deepEqual(parseViewRequest({ type: 'parserForSite', siteId: 'a.ts:3' }), {
    type: 'parserForSite',
    siteId: 'a.ts:3',
  });
});
