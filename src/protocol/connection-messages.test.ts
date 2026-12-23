import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseViewRequest } from './messages';

test('requests of the Connections tab are checked before they are acted on', () => {
  assert.deepEqual(parseViewRequest({ type: 'connectionActivity', extra: 1 }), { type: 'connectionActivity' });
  for (const type of ['connectionRead', 'connectionSignIn']) {
    assert.deepEqual(parseViewRequest({ type, connectionId: 'db', extra: 1 }), { type, connectionId: 'db' });
    assert.equal(parseViewRequest({ type }), undefined);
    assert.equal(parseViewRequest({ type, connectionId: '' }), undefined);
  }
  const logs = { type: 'connectionLogs', connectionId: 'db', atMs: 60000 };
  assert.deepEqual(parseViewRequest(logs), logs);
  for (const atMs of [undefined, '1', Infinity]) assert.equal(parseViewRequest({ ...logs, atMs }), undefined);
  const found = { type: 'addFoundConnection', store: 'github-actions' };
  assert.deepEqual(parseViewRequest(found), found);
  for (const store of [undefined, 'toString', 'fax'])
    assert.equal(parseViewRequest({ type: 'addFoundConnection', store }), undefined);
});
