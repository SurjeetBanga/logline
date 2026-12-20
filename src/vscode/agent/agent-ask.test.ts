import assert from 'node:assert/strict';
import test from 'node:test';
import { agentAskView, agentRequest, type AgentAskHost } from './agent-ask';

function host(share?: { sharedAt?: number }, fixes: unknown[] = []) {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return undefined;
    };
  const value: AgentAskHost = {
    ...(share
      ? { agentBridge: { sharedSince: () => share.sharedAt, recentReads: () => [{ agent: 'Claude Code', at: 9 }] } }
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
  assert.equal(agentAskView(host({}).value), undefined, 'nothing shared and no fix');
  const fix = {
    id: '2',
    message: 'Error: boom',
    agent: 'Claude Code',
    phase: 'failing',
    files: 1,
    source: 'api',
    at: 3,
  };
  assert.deepEqual(agentAskView(host({ sharedAt: 5 }, [fix]).value), {
    sharedAt: 5,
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
  // With settings, each session is priced, its tokens by model stay here, and the reply says where prices came from.
  const stat = {
    id: 'r2',
    agent: 'Claude Code',
    models: { 'claude-opus-5-5': { input: 1e6, output: 0 } },
  };
  const settings = new Map<string, unknown>([['aiUsage.discount', 50]]);
  const config = { get: <T>(key: string, fallback: T) => (settings.has(key) ? (settings.get(key) as T) : fallback) };
  const priced = await agentRequest(
    { ...value, config, agentSessions: { enabled: true, sessionStats: () => [stat] as never } },
    { type: 'agentSessions' },
  );
  assert.deepEqual(priced?.sessions, [
    { id: 'r2', agent: 'Claude Code', cost: { total: 2, input: 2, output: 0, cacheRead: 0, cacheWrite: 0 } },
  ]);
  assert.match(priced?.costNote ?? '', /^At your prices and discounts/);
  settings.set('aiUsage.showCost', false);
  const hidden = await agentRequest(
    { ...value, config, agentSessions: { enabled: true, sessionStats: () => [stat] as never } },
    { type: 'agentSessions' },
  );
  assert.deepEqual([hidden?.sessions, hidden?.costNote], [[{ id: 'r2', agent: 'Claude Code' }], undefined]);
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
