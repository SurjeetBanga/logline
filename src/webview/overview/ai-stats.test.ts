import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OverviewAgentSession, OverviewAi } from '../../protocol/overview';
import { NOW, setup, view } from '../../test/overview-harness';
import { ageText, barPercent, resetText } from './ai-stats';

const ai = (extra: Partial<OverviewAi> = {}): OverviewAi => ({ ...view().ai, ...extra });
const session = (id: string, input: number, extra: Partial<OverviewAgentSession> = {}): OverviewAgentSession => ({
  id,
  serverId: `agent:${id}`,
  agent: 'Claude Code',
  title: `Title ${id}`,
  tokens: { input, output: 0, cached: 0 },
  toolCalls: 0,
  failedCalls: 0,
  ...extra,
});

test('ages are one short unit', () => {
  assert.equal(ageText(NOW - 5_000, NOW), 'now');
  assert.equal(ageText(NOW + 5_000, NOW), 'now');
  assert.equal(ageText(NOW - 3 * 60_000, NOW), '3m');
  assert.equal(ageText(NOW - 2 * 3600_000 - 5, NOW), '2h');
  assert.equal(ageText(NOW - 4 * 86_400_000, NOW), '4d');
});

test('a reset shows the time within a day, and the date after', () => {
  assert.match(resetText(NOW + 3600_000, NOW), /^Resets at \d/);
  assert.match(resetText(NOW + 3 * 86_400_000, NOW), /^Resets \w+/);
  assert.ok(!resetText(NOW + 3 * 86_400_000, NOW).startsWith('Resets at'));
});

test('a bar is a share of the largest, and at least 2% when there is something', () => {
  assert.equal(barPercent(0, 100), 0);
  assert.equal(barPercent(5, 0), 0);
  assert.equal(barPercent(100, 100), 100);
  assert.equal(barPercent(1, 1000), 2);
  assert.equal(barPercent(250, 1000), 25);
});

test('Claude Code shows today tokens and the share read from cache', () => {
  const { overview, texts, key } = setup();
  overview.render(view());
  const shown = texts();
  for (const expected of ['AI stats', 'Today', 'Claude Code', '1.4M tok', '92% read from cache'])
    assert.ok(shown.includes(expected), expected);
  assert.equal(key('enable-claude'), undefined);
  overview.render(view({ ai: ai({ claude: { tokens: 0, cachedShare: 0 } }) }));
  assert.ok(texts().includes('0 tok'));
  assert.ok(!texts().some((value) => /read from cache/.test(value)));
  overview.render(view({ ai: ai({ claude: undefined }) }));
  assert.ok(texts().includes('0 tok'));
});

test('with Claude Code off it offers to turn it on', () => {
  const { overview, click, posted, texts } = setup();
  overview.render(view({ ai: ai({ claudeOn: false, claude: undefined, codexOn: false, codex: undefined }) }));
  assert.ok(!texts().includes('Claude Code'));
  click('enable-claude');
  click('enable-codex');
  assert.deepEqual(posted, [
    { type: 'command', command: 'enableClaudeUsage' },
    { type: 'command', command: 'enableCodexUsage' },
  ]);
});

test('Codex shows its limit with a meter and when it resets', () => {
  const { overview, texts, all } = setup();
  overview.render(view());
  assert.ok(texts().includes('Codex · 5h'));
  assert.ok(texts().includes('38%'));
  assert.ok(texts().some((value) => value.startsWith('Resets at')));
  const bar = all().find((node) => node.attributes['aria-label'] === 'Codex 5h limit used')!;
  assert.equal(bar.attributes['aria-valuenow'], '38');
  assert.equal(bar.className, 'meter');
  overview.render(view({ ai: ai({ codex: { window: 'week', usedPercent: 91, resetsAt: NOW + 5 * 86_400_000 } }) }));
  const warn = all().find((node) => node.attributes['aria-label'] === 'Codex week limit used')!;
  assert.equal(warn.className, 'meter full');
});

test('Codex on without a recorded limit says so', () => {
  const { overview, texts } = setup();
  overview.render(view({ ai: ai({ codex: undefined }) }));
  assert.ok(texts().includes('Codex: no limit recorded yet'));
});

test('Agent sessions in the header opens them', () => {
  const { overview, click, posted } = setup();
  overview.render(view());
  click('agent-sessions');
  assert.deepEqual(posted, [{ type: 'command', command: 'showAgentSessions' }]);
});

test('sessions off offers to show them; on with none says so', () => {
  const { overview, click, posted, texts, all } = setup();
  overview.render(view({ ai: ai({ sessionsEnabled: false }) }));
  assert.ok(!texts().includes('Tokens'));
  click('show-sessions');
  assert.deepEqual(posted, [{ type: 'command', command: 'showAgentSessions' }]);
  overview.render(view({ ai: ai({ sessionsEnabled: true, sessions: [] }) }));
  assert.ok(texts().includes('No agent sessions in this workspace yet'));
  assert.ok(!texts().includes('Tokens'));
  assert.ok(!all().some((node) => node.className === 'session'));
});

test('each session shows its title, total, bar, what it did, and age, and opens', () => {
  const { overview, key, posted, click, all, texts } = setup();
  overview.render(
    view({
      ai: ai({
        sessions: [
          session('big', 800_000, {
            tokens: { input: 800_000, output: 300_000, cached: 2_000_000 },
            model: 'opus',
            toolCalls: 46,
            failedCalls: 3,
            lastAt: NOW - 21 * 60_000,
          }),
          session('small', 5_000, {
            agent: 'Codex',
            tokens: { input: 1000, output: 100, cached: 0 },
            lastAt: NOW - 1000,
          }),
          session('empty', 0, { agent: 'Copilot', toolCalls: 2 }),
        ],
      }),
    }),
  );
  assert.ok(texts().includes('Tokens'));
  const big = key('session:big');
  assert.equal(big.title, 'Title big\nIn 800k · Out 300k · Cached 2M\nopus');
  assert.equal(key('session:small').title, 'Title small\nIn 1k · Out 100 · Cached 0');
  const within = (node: typeof big) => all(node);
  const texty = (node: typeof big) =>
    within(node)
      .map((item) => item.textContent)
      .filter(Boolean);
  assert.ok(texty(big).includes('1.1M'));
  assert.ok(texty(big).includes('21m'));
  assert.ok(texty(big).includes('3 failed'));
  assert.ok(texty(big).includes(' · opus'));
  assert.ok(texty(big).includes(' · 46 tools'));
  assert.ok(texty(key('session:small')).includes('now'));
  assert.ok(texty(key('session:empty')).includes(' · 2 tools'));
  assert.ok(!texty(key('session:empty')).some((value) => /failed|ago|\dm$/.test(value)));
  const width = (id: string) =>
    within(key(`session:${id}`)).find((node) => node.className === 'session-fill')!.style.width;
  assert.equal(width('big'), '100%');
  assert.equal(width('small'), '2%');
  assert.equal(width('empty'), '0%');
  click('session:big');
  assert.deepEqual(posted, [{ type: 'showSession', id: 'big' }]);
});

test('sharing on stops, off shares, and the agents that read are named', () => {
  const { overview, click, posted, texts } = setup();
  overview.render(view({ ai: ai({ sharing: { active: true, sources: 1 }, agents: ['Claude Code', 'Cursor'] }) }));
  assert.ok(texts().includes('On · 1 source'));
  assert.ok(texts().includes('Stop'));
  assert.ok(texts().includes('Read by Claude Code') && texts().includes('Read by Cursor'));
  click('share');
  overview.render(view({ ai: ai({ sharing: { active: true, sources: 3 } }) }));
  assert.ok(texts().includes('On · 3 sources'));
  overview.render(view({ ai: ai({ sharing: { active: false, sources: 0 }, agents: [] }) }));
  assert.ok(texts().includes('Not sharing'));
  assert.ok(texts().includes('Share'));
  assert.ok(!texts().some((value) => value.startsWith('Read by')));
  click('share');
  assert.deepEqual(posted, [
    { type: 'command', command: 'stopSharing' },
    { type: 'command', command: 'shareWithAgent' },
  ]);
});
