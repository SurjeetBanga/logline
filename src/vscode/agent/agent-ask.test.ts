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
    ...(reads ? { agentBridge: { shareReads: () => reads } } : {}),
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

test('the panel hears since when logs are shared, whether read, and the newest fix', () => {
  assert.equal(agentAskView(host({ read: false }).value), undefined, 'nothing shared and no fix');
  const fix = { id: '2', message: 'Error: boom', agent: 'Claude Code', phase: 'failing', files: 1, source: 'api' };
  assert.deepEqual(agentAskView(host({ sharedAt: 5, read: true }, [fix]).value), {
    sharedAt: 5,
    read: true,
    fix: { id: '2', message: 'Error: boom', agent: 'Claude Code', phase: 'failing' },
  });
});

test('each request goes to the investigator or the clipboard', async () => {
  const { value, calls } = host();
  await agentRequest(value, { type: 'askAgent', workflow: 'verify', query: 'x', chooseRuns: true });
  await agentRequest(value, { type: 'askAgent', workflow: 'triage', copy: true });
  await agentRequest(value, { type: 'sendEvents', ids: [1] });
  await agentRequest(value, { type: 'copyEvents', ids: [2] });
  await agentRequest(value, { type: 'fixAction', id: '3', action: 'show' });
  await agentRequest(value, { type: 'fixAction', id: '3', action: 'again' });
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
