import assert from 'node:assert/strict';
import test from 'node:test';
import { agentAskView, agentRequest, type AgentAskHost } from './agent-ask';

function host(reads?: { sharedAt?: number; read: boolean }, fixes: unknown[] = []) {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return undefined;
    };
  const value: AgentAskHost = {
    ...(reads
      ? { agentBridge: { shareReads: () => reads, recentReads: () => [{ agent: 'Claude Code', at: 9 }] } }
      : {}),
    agentSessions: { enabled: true, sessionStats: () => [{ id: 'r1' }] as never },
    investigator: {
      ask: record('ask'),
      sendEvents: record('sendEvents'),
      showFix: record('showFix'),
      fixAgain: record('fixAgain'),
      dismissFix: (id: string) => void calls.push(['dismissFix', id]),
      fixStates: () => fixes as never,
    },
    transfer: { copyEvents: record('copyEvents') },
  };
  return { value, calls };
}

test('the panel hears since when logs are shared, who read them and when, and every fix', () => {
  assert.equal(agentAskView(host({ read: false }).value), undefined, 'nothing shared and no fix');
  const fix = {
    id: '2',
    message: 'Error: boom',
    agent: 'Claude Code',
    phase: 'failing',
    files: 1,
    source: 'api',
    at: 3,
  };
  assert.deepEqual(agentAskView(host({ sharedAt: 5, read: true }, [fix]).value), {
    sharedAt: 5,
    read: true,
    readers: [{ agent: 'Claude Code', at: 9 }],
    fixes: [fix],
  });
});

test('the AI tab is answered with the agent sessions, or that they are off', async () => {
  const { value } = host();
  assert.deepEqual(await agentRequest(value, { type: 'agentSessions' }), {
    type: 'agentSessions',
    enabled: true,
    sessions: [{ id: 'r1' }],
  });
  const off = { ...value, agentSessions: { enabled: false, sessionStats: () => assert.fail('not read while off') } };
  assert.deepEqual(await agentRequest(off, { type: 'agentSessions' }), {
    type: 'agentSessions',
    enabled: false,
    sessions: [],
  });
  assert.equal(
    await agentRequest({ ...value, agentSessions: undefined }, { type: 'agentSessions' }).then((r) => r?.enabled),
    false,
  );
});

test('each request goes to the investigator or the clipboard', async () => {
  const { value, calls } = host();
  await agentRequest(value, { type: 'askAgent', workflow: 'verify', query: 'x', chooseRuns: true });
  await agentRequest(value, { type: 'askAgent', workflow: 'triage', copy: true });
  await agentRequest(value, { type: 'sendEvents', ids: [1] });
  await agentRequest(value, { type: 'copyEvents', ids: [2] });
  await agentRequest(value, { type: 'fixAction', id: '3', action: 'show' });
  await agentRequest(value, { type: 'fixAction', id: '3', action: 'again' });
  await agentRequest(value, { type: 'fixAction', id: '3', action: 'changes' });
  await agentRequest(value, { type: 'fixAction', id: '3', action: 'dismiss' });
  assert.deepEqual(calls, [
    ['ask', 'verify', 'x', true, undefined],
    ['ask', 'triage', undefined, undefined, 'copy'],
    ['sendEvents', [1]],
    ['copyEvents', [2]],
    ['showFix', '3'],
    ['fixAgain', '3'],
    ['dismissFix', '3'],
  ]);
});
