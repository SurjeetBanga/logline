import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CodexUsageTally,
  aiUsageSeverity,
  aiUsageText,
  aiUsageTooltip,
  appUsage,
  pieIcon,
  progressBar,
  readCodexLine,
  todayCosts,
  windowLabel,
  type AppUsage,
  type CodexUsage,
} from './codex-usage';
import type { GenAiCall } from '../otel/gen-ai';
import { pricing } from '../model-prices';

// Local times, as the tally's day is the local day.
const NOON = new Date(2026, 10, 15, 12).getTime();
const YESTERDAY = new Date(2026, 10, 14, 23).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const seconds = (ms: number) => Math.floor(ms / 1000);

function codexLine(at: number, total: number, limits?: unknown): string {
  return JSON.stringify({
    timestamp: iso(at),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { last_token_usage: { input_tokens: total - 10, output_tokens: 10, total_tokens: total } },
      rate_limits: limits,
    },
  });
}
const NO_APP: AppUsage = { calls: 0, tokens: 0 };

test('a Codex token count gives the last turn and the plan limits', () => {
  const resets = NOON + 2 * 3600_000;
  const limits = {
    primary: { used_percent: 38, window_minutes: 300, resets_at: seconds(resets) },
    secondary: { used_percent: 12, window_minutes: 10080, resets_at: seconds(resets) + 60 },
  };
  assert.deepEqual(readCodexLine(codexLine(NOON, 15672, limits)), [
    { kind: 'tokens', at: NOON, tokens: 15672, input: 15662, cached: 0, output: 10 },
    { kind: 'limit', at: NOON, window: '5h', minutes: 300, usedPercent: 38, resetsAt: seconds(resets) * 1000 },
    {
      kind: 'limit',
      at: NOON,
      window: '7d',
      minutes: 10080,
      usedPercent: 12,
      resetsAt: (seconds(resets) + 60) * 1000,
    },
  ]);
  // A window with no figures is left out, and a turn with no total is added up.
  const partial = JSON.stringify({
    timestamp: 'not a time',
    payload: {
      type: 'token_count',
      info: { last_token_usage: { input_tokens: 5, output_tokens: 2 } },
      rate_limits: { primary: { used_percent: 1 }, secondary: null },
    },
  });
  assert.deepEqual(readCodexLine(partial), [{ kind: 'tokens', at: 0, tokens: 7, input: 5, cached: 0, output: 2 }]);
  assert.deepEqual(readCodexLine('{"payload":{"type":"agent_message"}}'), []);
  assert.deepEqual(readCodexLine('{"payload":{"type":"other","note":"token_count"}}'), []);
  assert.deepEqual(readCodexLine('{"payload":{"type":"token_count"}}'), []);
  assert.deepEqual(readCodexLine('{"payload":"token_count"'), []);
  assert.equal(windowLabel(43200), '30d');
  assert.equal(windowLabel(90), '90m');
});

test("the tally counts only today's tokens and starts again the next day", () => {
  const tally = new CodexUsageTally();
  const add = (line: string, source = 'a', now = NOON) => {
    for (const record of readCodexLine(line)) tally.add(record, source, now);
  };
  add(codexLine(YESTERDAY, 300));
  add(codexLine(NOON, 100));
  add(codexLine(NOON, 50), 'b');
  assert.equal(tally.totals(NOON).tokens, 150);
  tally.forget('b');
  assert.equal(tally.totals(NOON).tokens, 100);
  const tomorrow = NOON + 24 * 3600_000;
  assert.equal(tally.totals(tomorrow).tokens, 0);
  add(codexLine(tomorrow, 7), 'a', tomorrow);
  assert.equal(tally.totals(tomorrow).tokens, 7);
  // The days before stay, for a longer period to add up.
  assert.equal(tally.totals(tomorrow, '2026-11-15').tokens, 107);
  assert.equal(tally.totals(tomorrow, '2026-11-14').tokens, 407);
  const month = NOON + 31 * 24 * 3600_000;
  assert.equal(tally.totals(month, '2026-01-01').tokens, 7, 'until they are older than the days kept');
  add(codexLine(NOON, 100), 'a', month);
  assert.equal(tally.totals(month, '2026-01-01').tokens, 7, 'and are not read back');
});

test('the tally keeps each turn by the model the session file last named, to price the day', () => {
  const tally = new CodexUsageTally();
  const add = (line: string, source = 'a') => {
    for (const record of readCodexLine(line)) tally.add(record, source, NOON);
  };
  const turn = (model: string) => JSON.stringify({ timestamp: iso(NOON), type: 'turn_context', payload: { model } });
  const usage = (input: number, cached: number, output: number) =>
    JSON.stringify({
      timestamp: iso(NOON),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } },
      },
    });
  assert.deepEqual(readCodexLine(turn('gpt-5.3-codex')), [{ kind: 'model', at: NOON, model: 'gpt-5.3-codex' }]);
  assert.deepEqual(readCodexLine(JSON.stringify({ type: 'turn_context', payload: {} })), []);
  add(usage(10, 0, 1));
  add(turn('gpt-5.3-codex'));
  add(usage(100, 60, 5));
  add(usage(100, 80, 5));
  add(turn('gpt-5.5'), 'b');
  add(usage(7, 0, 3), 'b');
  assert.deepEqual(tally.totals(NOON).models, {
    '': { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 },
    'gpt-5.3-codex': { input: 60, output: 10, cacheRead: 140, cacheWrite: 0, cacheWrite1h: 0 },
    'gpt-5.5': { input: 7, output: 3, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 },
  });
  // The model holds into the next day.
  const tomorrow = NOON + 24 * 3600_000;
  for (const record of readCodexLine(usage(1, 0, 1).replace(iso(NOON), iso(tomorrow))))
    tally.add(record, 'b', tomorrow);
  assert.deepEqual(Object.keys(tally.totals(tomorrow).models ?? {}), ['gpt-5.5']);
});

test('the tally keeps the newest reading of each limit window until it resets', () => {
  const tally = new CodexUsageTally();
  const limit = (window: string, minutes: number, usedPercent: number, at: number, resetsAt: number) =>
    tally.add({ kind: 'limit', at, window, minutes, usedPercent, resetsAt }, 'x', NOON);
  limit('7d', 10080, 12, NOON, NOON + 9000);
  limit('5h', 300, 38, NOON, NOON + 5000);
  // An older reading does not replace a newer one.
  limit('5h', 300, 90, NOON - 5, NOON + 5000);
  assert.deepEqual(
    tally.totals(NOON).limits.map((entry) => `${entry.window} ${entry.usedPercent}`),
    ['5h 38', '7d 12'],
  );
  assert.equal(tally.totals(NOON).limits[0].asOf, NOON);
  assert.deepEqual(
    tally.totals(NOON + 6000).limits.map((entry) => entry.window),
    ['7d'],
  );
});

test("the app's calls are counted with their tokens", () => {
  const call = (input: number, output: number): GenAiCall => ({
    traceId: 't',
    spanId: 's',
    operation: 'chat',
    kind: 'model',
    name: 'chat',
    service: 'api',
    startMs: 0,
    durationMs: 1,
    inputTokens: input,
    outputTokens: output,
    error: false,
    hasContent: false,
  });
  assert.deepEqual(appUsage([call(40, 8), call(1, 1)]), {
    calls: 2,
    tokens: 50,
    models: { 'unknown model': { input: 41, output: 9, cacheRead: 0, cacheWrite: 0 } },
  });
  assert.deepEqual(appUsage([]), NO_APP);
});

test('bars fill by tenths, and a pie is full or empty only when the limit is', () => {
  assert.deepEqual(
    [0, 1, 23, 38, 86, 98, 99.9, 100, 140, -5].map(pieIcon),
    [0, 5, 25, 40, 85, 95, 95, 100, 100, 0].map((step) => `$(logline-pie-${step})`),
  );
  assert.deepEqual(
    [0, 41, 86, 100, 140].map((percent) => progressBar(percent)),
    ['░░░░░░░░░░', '████░░░░░░', '█████████░', '██████████', '██████████'],
  );
});

test('every pie the code can show is an icon the extension declares', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
    contributes: { icons: Record<string, unknown> };
  };
  const icons = manifest.contributes.icons;
  assert.ok('logline-mark' in icons);
  for (let percent = 0; percent <= 100; percent++) assert.ok(pieIcon(percent).slice(2, -1) in icons, pieIcon(percent));
});

const limit = (window: string, usedPercent: number, resetsAt = NOON + 3600_000) => ({
  window,
  usedPercent,
  resetsAt,
  asOf: NOON - 60_000,
});
const USAGE: CodexUsage = { tokens: 65_000, limits: [limit('5h', 38), limit('7d', 12)] };

test("the status text is today's tokens, then Codex's fullest limit", () => {
  assert.equal(aiUsageText(USAGE, NO_APP), '$(logline-mark) 65k tok  $(logline-pie-40) Codex 38%');
  assert.equal(aiUsageText({ tokens: 65_000, limits: [] }, NO_APP), '$(logline-mark) 65k tok');
  assert.equal(
    aiUsageText({ tokens: 0, limits: [limit('5h', 38)] }, NO_APP),
    '$(logline-mark) $(logline-pie-40) Codex 38%',
  );
  // With no agent tokens or limit, the app's calls stand in; with nothing, the icon alone.
  const app = { calls: 12, tokens: 48_000 };
  assert.equal(aiUsageText({ tokens: 0, limits: [] }, app), '$(logline-mark) 12 calls');
  assert.equal(aiUsageText({ tokens: 0, limits: [] }, { ...app, calls: 1 }), '$(logline-mark) 1 call');
  assert.equal(aiUsageText({ tokens: 0, limits: [] }, NO_APP), '$(logline-mark)');
  // A reached limit is never shown as more than all of it.
  assert.equal(
    aiUsageText({ tokens: 0, limits: [limit('5h', 104)] }, NO_APP),
    '$(logline-mark) $(logline-pie-100) Codex 100%',
  );
});

test('the item takes a warning colour from 80% and an error colour at the limit', () => {
  assert.equal(aiUsageSeverity(USAGE), undefined);
  assert.equal(aiUsageSeverity({ tokens: 0, limits: [limit('5h', 80)] }), 'warning');
  assert.equal(aiUsageSeverity({ tokens: 0, limits: [limit('5h', 86), limit('7d', 100)] }), 'error');
  assert.equal(aiUsageSeverity({ tokens: 0, limits: [] }), undefined);
});

test('the hover has a row for Codex and the app, and Codex usage while it is off', () => {
  const options = { codex: true, now: NOON, locale: 'en-US' };
  const usage: CodexUsage = {
    tokens: 65_000,
    limits: [
      limit('5h', 86, new Date(2026, 10, 15, 15, 40).getTime()),
      limit('7d', 41, new Date(2026, 10, 19, 9).getTime()),
    ],
  };
  const text = aiUsageTooltip(usage, { calls: 12, tokens: 48_000 }, options);
  assert.match(text, /^\*\*AI usage today\*\*/);
  assert.doesNotMatch(text, /Min|Medium|Max|Settings|Open Logs/);
  assert.match(
    text,
    /\| Codex \| <span style="color:var\(--vscode-editorWarning-foreground\);">█████████░ 5h 86% until 3:40 PM<\/span> · ████░░░░░░ 7d 41% \| 65k tok \|/,
  );
  assert.match(text, /\| This app \| 12 calls \| 48k tok \|/);
  assert.match(text, /Limits as of 1 min ago · Click for Agents$/);
  assert.doesNotMatch(text, /Turn on/);
  // A reset later this week is named by its day, and a reached limit takes the error colour.
  assert.match(aiUsageTooltip({ tokens: 0, limits: [usage.limits[1]] }, NO_APP, options), /7d 41% until Thu/);
  assert.match(
    aiUsageTooltip({ tokens: 0, limits: [limit('30d', 100, new Date(2026, 10, 30, 9).getTime())] }, NO_APP, options),
    /editorError-foreground\);">██████████ 30d 100% until Nov 30</,
  );

  const fresh = aiUsageTooltip({ tokens: 0, limits: [] }, { calls: 1, tokens: 900 }, { ...options, codex: false });
  assert.match(fresh, /\| This app \| 1 call \| 900 tok \|/);
  assert.match(fresh, /Turn on \[Codex usage\]\(command:logline\.enableCodexUsage\)/);
  assert.match(fresh, /Nothing is sent\./);
  assert.doesNotMatch(fresh, /Codex \||Limits as of/);
  // How long ago the limits were read, at every scale.
  const aged = (ago: number) =>
    aiUsageTooltip({ tokens: 0, limits: [{ ...limit('5h', 5), asOf: NOON - ago }] }, NO_APP, options);
  assert.match(aged(10_000), /Limits as of just now/);
  assert.match(aged(3 * 3600_000), /Limits as of 3 h ago/);
  assert.match(aged(50 * 3600_000), /Limits as of 2 d ago/);
  // Nothing at all still says where the detail is.
  assert.equal(aiUsageTooltip({ tokens: 0, limits: [] }, NO_APP, options), '**AI usage today**\n\nClick for Agents');
});

test('Claude Code tokens join the status text and the hover', () => {
  const claude = { tokens: 125_000, cachedShare: 0.8 };
  assert.equal(aiUsageText({ tokens: 0, limits: [] }, NO_APP, claude), '$(logline-mark) 125k tok');
  // The agents' tokens are added up.
  assert.equal(
    aiUsageText({ tokens: 65_000, limits: [limit('5h', 38)] }, NO_APP, claude),
    '$(logline-mark) 190k tok  $(logline-pie-40) Codex 38%',
  );
  assert.equal(aiUsageText({ tokens: 0, limits: [] }, NO_APP, { tokens: 0, cachedShare: 0 }), '$(logline-mark)');

  const options = { codex: true, now: NOON, locale: 'en-US' };
  const tip = aiUsageTooltip({ tokens: 0, limits: [] }, NO_APP, { ...options, claude: true, claudeUsage: claude });
  assert.match(tip, /\| Claude Code \| \| 125k tok \|/);
  assert.doesNotMatch(tip, /Turn on|cache/);
  const offer = aiUsageTooltip({ tokens: 0, limits: [] }, NO_APP, { ...options, codex: false, claude: false });
  assert.match(
    offer,
    /Turn on \[Codex usage\]\(command:logline\.enableCodexUsage\) · \[Claude Code usage\]\(command:logline\.enableClaudeUsage\)/,
  );
  const claudeOnly = aiUsageTooltip({ tokens: 0, limits: [] }, NO_APP, { ...options, claude: false });
  assert.match(claudeOnly, /Turn on \[Claude Code usage\]\(command:logline\.enableClaudeUsage\)  \n/);
  assert.doesNotMatch(claudeOnly, /Codex usage\]/);
  assert.doesNotMatch(aiUsageTooltip({ tokens: 0, limits: [] }, NO_APP, options), /Claude Code/);
});

test("Copilot's tokens of today join the hover, without a session count", () => {
  const options = { codex: true, now: NOON, locale: 'en-US' };
  const tooltip = aiUsageTooltip({ tokens: 0, limits: [] }, NO_APP, { ...options, copilot: { tokens: 48_000 } });
  assert.match(tooltip, /\| Copilot \| \| 48k tok \|/);
  assert.doesNotMatch(tooltip, /session/);
  assert.doesNotMatch(aiUsageTooltip({ tokens: 0, limits: [] }, NO_APP, options), /Copilot/);
});

test("today's cost joins the status text and the hover, with Copilot on its plan and where prices came from", () => {
  const options = { codex: true, now: NOON, locale: 'en-US' };
  const opus = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
  // $4 + $20 for Claude Code, $1.75 + $14 for Codex, and $0.0003 for the app's call.
  const claude = { tokens: 2_000_000, cachedShare: 0, models: { 'claude-opus-5-5': opus } };
  const usage: CodexUsage = { tokens: 2_000_000, limits: [], models: { 'gpt-5.3-codex': opus } };
  const app: AppUsage = { calls: 1, tokens: 300, models: { 'gpt-4o-mini': { input: 1000, output: 200 } } };
  const costs = pricing();
  const today = todayCosts(usage, app, claude, costs);
  assert.deepEqual(
    [today.claude, today.codex, today.app?.toFixed(5), today.total?.toFixed(2)],
    [24, 15.75, '0.00027', '39.75'],
  );
  assert.equal(aiUsageText(usage, app, claude, undefined, today.total), '$(logline-mark) 4.0M tok  ≈ $40');
  assert.equal(aiUsageText(usage, app, claude, undefined, 0.42), '$(logline-mark) 4.0M tok  ≈ $0.42');
  const tooltip = aiUsageTooltip(usage, app, {
    ...options,
    claude: true,
    claudeUsage: claude,
    copilot: { tokens: 48_000 },
    costs,
  });
  assert.match(tooltip, /\| Claude Code \| \| 2\.0M tok \| ≈ \$24 \|/);
  assert.match(tooltip, /\| Copilot \| \| 48k tok \| plan \|/);
  assert.match(tooltip, /\| This app \| 1 call \| 300 tok \| ≈ \$0\.00027 \|/);
  assert.match(tooltip, /\*\*Today ≈ \$40\*\*/);
  assert.match(tooltip, /At API prices of \d{4}-\d{2}-\d{2}\. Plans such as Claude Max/);
  assert.match(tooltip, /\[Prices…\]\(command:workbench\.action\.openSettings\?/);
  // A discount of the person's own says so; with costs off, nothing of them is shown.
  assert.match(
    aiUsageTooltip(usage, app, { ...options, claudeUsage: claude, costs: pricing({ discount: 20 }) }),
    /At your prices and discounts/,
  );
  const off = pricing({ showCost: false });
  assert.deepEqual(todayCosts(usage, app, claude, off), {});
  assert.doesNotMatch(aiUsageTooltip(usage, app, { ...options, claudeUsage: claude, costs: off }), /≈|plan|Today/);
  // A model with no price adds nothing, and with nothing priced there is no cost column.
  const unknown: CodexUsage = { tokens: 10, limits: [], models: { 'some-model': opus } };
  assert.deepEqual(todayCosts(unknown, NO_APP, undefined, costs), {});
  assert.match(aiUsageTooltip(unknown, NO_APP, { ...options, costs }), /\| Codex \| {2}\| 10 tok \|$/m);
});
