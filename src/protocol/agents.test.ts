import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENTS_COMMANDS, agentsRequest } from './agents';

test('agentsRequest reads ready', () => {
  assert.deepEqual(agentsRequest({ type: 'ready' }), { type: 'ready' });
});

test('agentsRequest cleans a filter', () => {
  assert.deepEqual(
    agentsRequest({
      type: 'filter',
      filter: { hiddenAgents: ['Codex', 1], activeOnly: true, sort: 'tokens', hiddenModels: ['x'] },
    }),
    { type: 'filter', filter: { hiddenAgents: ['Codex'], activeOnly: true, sort: 'tokens', period: 'month' } },
  );
  assert.deepEqual(agentsRequest({ type: 'filter' }), {
    type: 'filter',
    filter: { hiddenAgents: [], activeOnly: false, sort: 'recent', period: 'month' },
  });
});

test('agentsRequest reads showSession with an id', () => {
  assert.deepEqual(agentsRequest({ type: 'showSession', id: 'run-1' }), { type: 'showSession', id: 'run-1' });
});

test('agentsRequest reads every command', () => {
  for (const command of AGENTS_COMMANDS) {
    assert.deepEqual(agentsRequest({ type: 'command', command }), { type: 'command', command });
  }
});

test('agentsRequest rejects malformed input', () => {
  for (const message of [
    null,
    undefined,
    'ready',
    42,
    {},
    { type: 'nope' },
    { type: 'showSession' },
    { type: 'showSession', id: '' },
    { type: 'showSession', id: 7 },
    { type: 'command' },
    { type: 'command', command: 'rm -rf' },
  ]) {
    assert.equal(agentsRequest(message), undefined);
  }
});
