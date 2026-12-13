import assert from 'node:assert/strict';
import test from 'node:test';
import { parseViewRequest } from './messages';

test('Fix on a row is an investigate request from the row', () => {
  assert.deepEqual(parseViewRequest({ type: 'investigate', id: 7, from: 'row' }), {
    type: 'investigate',
    id: 7,
    from: 'row',
  });
});

test('Ask agent names a known workflow, with the search and how to share', () => {
  assert.deepEqual(parseViewRequest({ type: 'askAgent', workflow: 'triage', query: 'level:error', chooseRuns: true }), {
    type: 'askAgent',
    workflow: 'triage',
    query: 'level:error',
    chooseRuns: true,
  });
  assert.deepEqual(parseViewRequest({ type: 'askAgent', workflow: 'triage', copy: true }), {
    type: 'askAgent',
    workflow: 'triage',
    copy: true,
  });
  assert.deepEqual(parseViewRequest({ type: 'askAgent', workflow: 'verify', query: '', chooseRuns: 'yes' }), {
    type: 'askAgent',
    workflow: 'verify',
  });
  assert.equal(parseViewRequest({ type: 'askAgent', workflow: 'rm -rf' }), undefined);
  const long = parseViewRequest({ type: 'askAgent', workflow: 'slow-request', query: 'x'.repeat(3000) });
  assert.equal(long?.type === 'askAgent' && long.query?.length, 2000);
});

test('picked rows carry their event ids, each once', () => {
  assert.deepEqual(parseViewRequest({ type: 'sendEvents', ids: [3, 3, 'x', -1, 1.5, 9] }), {
    type: 'sendEvents',
    ids: [3, 9],
  });
  assert.deepEqual(parseViewRequest({ type: 'copyEvents', ids: [1] }), { type: 'copyEvents', ids: [1] });
  assert.equal(parseViewRequest({ type: 'copyEvents', ids: [] }), undefined);
  assert.equal(parseViewRequest({ type: 'sendEvents', ids: 'all' }), undefined);
  const many = parseViewRequest({ type: 'sendEvents', ids: Array.from({ length: 2000 }, (_, id) => id) });
  assert.equal(many?.type === 'sendEvents' && many.ids.length, 1000);
});

test('the fix banner and the AI tab act on a fix by its id', () => {
  assert.deepEqual(parseViewRequest({ type: 'fixAction', id: '2', action: 'again' }), {
    type: 'fixAction',
    id: '2',
    action: 'again',
  });
  assert.equal(parseViewRequest({ type: 'fixAction', id: '2', action: 'changes' })?.type, 'fixAction', 'Review');
  assert.equal(parseViewRequest({ type: 'fixAction', id: '2', action: 'rerun' }), undefined);
  assert.deepEqual(parseViewRequest({ type: 'agentSessions', extra: 1 }), { type: 'agentSessions' });
  assert.equal(parseViewRequest({ type: 'fixAction', id: 2, action: 'show' }), undefined);
});
