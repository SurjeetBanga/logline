import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodexUsage } from '../../core/agents/codex-usage';
import { usageCalendar } from '../../core/agents/usage-ledger';
import type { GenAiCall } from '../../core/otel/gen-ai';
import { fakeVscode, type FakeStatusBarItem, type MarkdownString } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
/** The status bar item of the window `setup` made. */
let item: FakeStatusBarItem & { tooltip?: MarkdownString };
const ui = {
  get created() {
    return [item.id, item.alignment, item.priority];
  },
  /** The level chosen from the list of details. */
  picked: undefined as { level: string } | undefined,
  executed: fake.commands.executed,
};
fake.prompts.pick = (items: { level: string }[]) => items.find((choice) => choice.level === ui.picked?.level);
const settings = fake.settings;
const registered = fake.commands.registered;
const { AiUsageStatus, agentNames } = withVscode(
  fake.vscode,
  () => require('./ai-usage-status') as typeof import('./ai-usage-status'),
);

const NOW = new Date(2026, 10, 15, 12).getTime();
const background = () => item.backgroundColor?.id;
const limit = (usedPercent: number) => ({ window: '5h', usedPercent, resetsAt: NOW + 3600_000, asOf: NOW });
const call = (): GenAiCall => ({
  traceId: 't',
  spanId: 's',
  operation: 'chat',
  kind: 'model',
  name: 'chat',
  service: 'api',
  startMs: 0,
  durationMs: 1,
  inputTokens: 10,
  outputTokens: 2,
  error: false,
  hasContent: false,
});

function setup(
  usage: CodexUsage = { tokens: 0, limits: [] },
  codex = true,
  claude?: { tokens: number; cachedShare: number },
) {
  fake.messages.clear();
  fake.commands.clear();
  fake.statusBar.available = true;
  ui.picked = undefined;
  settings.clear();
  if (codex) settings.set('logline.aiUsage.codex', true);
  const state = {
    usage,
    calls: [] as GenAiCall[],
    polls: 0,
    fail: false,
    copilot: undefined as { tokens: number } | undefined,
    chosen: 0,
  };
  const status = new AiUsageStatus({
    config: {
      get: <T>(key: string, fallback: T) =>
        settings.has(`logline.${key}`) ? (settings.get(`logline.${key}`) as T) : fallback,
    },
    calls: () => state.calls,
    reader: {
      poll: async () => {
        state.polls++;
        if (state.fail) throw new Error('unreadable');
        return state.usage;
      },
    },
    ...(claude ? { claudeReader: { poll: async () => claude } } : {}),
    copilot: () => state.copilot,
    chosen: () => state.chosen++,
    now: () => NOW,
  });
  item = fake.statusBar.items.at(-1)! as typeof item;
  return { status, state, run: (id: string, ...args: unknown[]) => registered.get(id)!(...args) };
}

test("the item sits on the right and shows Codex's limit, with the colours of the editor", async () => {
  const { status, state } = setup({ tokens: 1200, limits: [limit(23)] });
  await status.refresh();
  assert.deepEqual(ui.created.slice(0, 2), ['logline.aiUsage', 2]);
  assert.equal(item.command, 'logline.showAiUsage');
  assert.equal(item.text, '$(logline-mark) 1.2k tok  $(logline-pie-25) Codex 23%');
  assert.equal(background(), undefined);
  assert.equal(item.shown, true);
  assert.match(item.tooltip!.value, /^\*\*AI usage\*\*\n/);
  assert.equal(item.tooltip!.supportHtml, true);
  assert.deepEqual((item.tooltip!.isTrusted as { enabledCommands: string[] }).enabledCommands, [
    'logline.enableCodexUsage',
    'logline.enableClaudeUsage',
    'workbench.action.openSettings',
  ]);
  // A poll that changes nothing leaves the item alone.
  await status.refresh();
  assert.equal(item.shows, 1);
  state.usage = { tokens: 0, limits: [limit(86)] };
  await status.refresh();
  assert.equal(background(), 'statusBarItem.warningBackground');
  state.usage = { tokens: 0, limits: [limit(100)] };
  await status.refresh();
  assert.equal(background(), 'statusBarItem.errorBackground');
  // A read that fails keeps what was shown.
  state.fail = true;
  await status.refresh();
  assert.equal(item.text, '$(logline-mark) $(logline-pie-100) Codex 100%');
  assert.equal(item.shows, 1);
  status.dispose();
  assert.equal(item.disposed, true);
  assert.equal(registered.size, 0);
});

test('Codex is not read until that is turned on; until then the item shows the mark and the calls of the app', async () => {
  const { status, state, run } = setup({ tokens: 0, limits: [limit(38)] }, false);
  await status.refresh();
  assert.equal(state.polls, 0);
  assert.equal(item.shown, true);
  assert.equal(item.text, '$(logline-mark)');
  state.calls = [call()];
  await status.refresh();
  assert.equal(item.text, '$(logline-mark) 1 call');
  assert.match(item.tooltip!.value, /Turn on \[Codex usage\]/);
  await run('logline.enableCodexUsage');
  assert.equal(settings.has('logline.aiUsage.codex'), false);
  fake.messages.answer = 'Show Usage';
  await run('logline.enableCodexUsage');
  assert.equal(settings.get('logline.aiUsage.codex'), true);
  fake.settings.fire('logline.aiUsage');
  await status.refresh();
  assert.equal(item.text, '$(logline-mark) $(logline-pie-40) Codex 38%');
  // Turned off, the item goes and nothing is read.
  settings.set('logline.aiUsage.enabled', false);
  const polls = state.polls;
  await status.refresh();
  assert.equal(item.shown, false);
  assert.equal(state.polls, polls);
  // Other settings change nothing.
  settings.set('logline.aiUsage.enabled', true);
  fake.settings.fire('editor');
  assert.equal(item.shown, false);
  status.dispose();
});

test('a click opens the Agents view, and is counted', async () => {
  const { status, run, state } = setup({ tokens: 65_000, limits: [limit(38)] });
  await run('logline.showAiUsage');
  assert.deepEqual(ui.executed, ['logline.agents.focus']);
  assert.equal(state.chosen, 1);
  assert.equal(registered.has('logline.setAiUsageDetail'), false);
  status.dispose();
});

test('a host with no status bar still registers its commands', async () => {
  const { status, state } = setup({ tokens: 0, limits: [limit(50)] });
  status.dispose();
  fake.statusBar.available = false;
  const bare = new AiUsageStatus({
    config: { get: <T>(_key: string, fallback: T) => fallback },
    calls: () => state.calls,
    reader: { poll: async () => state.usage },
  });
  await bare.refresh();
  assert.ok(registered.has('logline.showAiUsage'));
  bare.dispose();
});

test('the agent sessions dialog names the agents on offer, or both', () => {
  assert.equal(agentNames(['Claude Code']), 'Claude Code keeps');
  assert.equal(agentNames(['Claude Code', 'Codex']), 'Claude Code and Codex keep');
  assert.equal(agentNames(), 'Claude Code, Codex and Copilot keep');
  assert.equal(agentNames([]), 'Claude Code, Codex and Copilot keep');
});

test('the latest usage is given with what is turned on, and listeners hear a read that changed something', async () => {
  const claude = { tokens: 500, cachedShare: 0.5 };
  const { status, state } = setup({ tokens: 0, limits: [limit(23)] }, true, claude);
  let heard = 0;
  const listener = status.onDidRead(() => heard++);
  await status.refresh();
  // The periods the month is read back for, by default.
  const calendar = usageCalendar({ history: 'month', monthStart: 1 }, NOW);
  assert.deepEqual(status.latest(), {
    codex: { tokens: 0, limits: [limit(23)] },
    claude: { tokens: 0, cachedShare: 0 },
    codexOn: true,
    claudeOn: false,
    calendar,
  });
  assert.equal(heard, 1);
  await status.refresh();
  assert.equal(heard, 1, 'a read that changed nothing is not announced');
  settings.set('logline.aiUsage.claude', true);
  await status.refresh();
  assert.equal(status.latest().claudeOn, true);
  assert.equal(heard, 2);
  state.usage = { tokens: 0, limits: [limit(50)] };
  await status.refresh();
  assert.equal(heard, 3);
  settings.set('logline.aiUsage.enabled', false);
  await status.refresh();
  assert.deepEqual(status.latest(), {
    codex: { tokens: 0, limits: [] },
    claude: { tokens: 0, cachedShare: 0 },
    codexOn: false,
    claudeOn: false,
    calendar,
  });
  settings.set('logline.aiUsage.history', 'today');
  assert.equal(status.latest().calendar, undefined, 'only today is read');
  settings.set('logline.aiUsage.history', 'month');
  listener.dispose();
  settings.set('logline.aiUsage.enabled', true);
  await status.refresh();
  assert.equal(heard, 4);
  status.dispose();
});

test('turning Claude Code or Codex usage on also turns AI usage on when it is off', async () => {
  const claude = { tokens: 0, cachedShare: 0 };
  const { status, run } = setup({ tokens: 0, limits: [] }, false, claude);
  settings.set('logline.aiUsage.enabled', false);
  fake.messages.answer = 'Show Usage';
  await run('logline.enableClaudeUsage');
  assert.equal(settings.get('logline.aiUsage.claude'), true);
  assert.equal(settings.get('logline.aiUsage.enabled'), true);
  settings.set('logline.aiUsage.enabled', false);
  await run('logline.enableCodexUsage');
  assert.equal(settings.get('logline.aiUsage.codex'), true);
  assert.equal(settings.get('logline.aiUsage.enabled'), true);
  status.dispose();
});

test('turning on Claude Code usage with nothing read yet is still announced', async () => {
  const { status } = setup({ tokens: 0, limits: [] }, false, { tokens: 0, cachedShare: 0 });
  await status.refresh();
  let heard = 0;
  status.onDidRead(() => heard++);
  settings.set('logline.aiUsage.claude', true);
  await status.refresh();
  assert.equal(heard, 1);
  status.dispose();
});

test("the hover shows Copilot's tokens of today, and a change to them is redrawn", async () => {
  const { status, state } = setup({ tokens: 0, limits: [limit(23)] });
  await status.refresh();
  assert.doesNotMatch(item.tooltip!.value, /Copilot/);
  state.copilot = { tokens: 48_000 };
  await status.refresh();
  assert.match(item.tooltip!.value, /\| Copilot \| 48k \| 48k \| 48k \|/);
  assert.match(item.text, /48k tok/, 'the total counts every agent the hover lists');
  status.dispose();
});

test('the item and its hover follow the settings for how far back, and for what the item counts', async () => {
  const total = (tokens: number) => ({ tokens, models: {} });
  const periods = { today: total(1200), week: total(5000), month: total(48_000) };
  const { status } = setup({ tokens: 1200, limits: [], periods });
  await status.refresh();
  assert.equal(item.text, '$(logline-mark) 1.2k tok');
  assert.match(item.tooltip!.value, /\| Codex \| 1\.2k \| 5\.0k \| 48k \|/);
  settings.set('logline.aiUsage.statusBarPeriod', 'month');
  await status.refresh();
  assert.equal(item.text, '$(logline-mark) 48k tok this month');
  assert.match(item.tooltip!.value, /This month ●/);
  // Only today is read: the hover is of today, and there is no month to count.
  settings.set('logline.aiUsage.history', 'today');
  await status.refresh();
  assert.equal(item.text, '$(logline-mark) 1.2k tok');
  assert.match(item.tooltip!.value, /^\*\*AI usage today\*\*/);
  status.dispose();
});

test("the item's cost is of the tokens beside it, without the app's own calls", async () => {
  const usage = {
    tokens: 1000,
    limits: [],
    models: { 'gpt-5.5': { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 } },
  };
  const { status, state } = setup(usage);
  settings.set('logline.aiUsage.history', 'today');
  state.calls = [call()].map((each) => ({ ...each, model: 'gpt-5.5', inputTokens: 1_000_000, outputTokens: 0 }));
  await status.refresh();
  assert.equal(item.text, '$(logline-mark) 1.0k tok  ≈ $5');
  assert.match(item.tooltip!.value, /\*\*Today ≈ \$10\*\*/, 'the hover adds the app, which it names');
  status.dispose();
});
