import assert from 'node:assert/strict';
import test from 'node:test';
import { copilotToday, type SessionSpend } from './copilot-usage';

const NOW = new Date(2026, 11, 7, 15, 0).getTime();
const MIDNIGHT = new Date(2026, 11, 7).getTime();
const session = (serverId: string, input: number, lastAt?: number): SessionSpend => ({
  serverId,
  tokens: { input, output: 10 },
  ...(lastAt === undefined ? {} : { lastAt }),
});

test('Copilot today adds up its sessions active since midnight, input and output', () => {
  const sessions = [
    session('agent:copilot', 100, NOW - 1),
    session('agent:copilot', 200, MIDNIGHT),
    session('agent:copilot', 400, MIDNIGHT - 1),
    session('agent:copilot', 800),
    session('agent:claude-code', 1_600, NOW),
  ];
  assert.deepEqual(copilotToday(sessions, NOW), { tokens: 320 });
  assert.deepEqual(copilotToday(sessions, NOW, MIDNIGHT - 1), { tokens: 730 }, 'or since an earlier time');
});

test('Copilot today is nothing without a Copilot session active today', () => {
  assert.equal(copilotToday([], NOW), undefined);
  assert.equal(
    copilotToday([session('agent:copilot', 1, MIDNIGHT - 1), session('agent:codex', 1, NOW)], NOW),
    undefined,
  );
});
