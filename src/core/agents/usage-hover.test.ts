import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pricing } from '../model-prices';
import type { ClaudeUsage } from './claude-usage';
import type { AppUsage, CodexUsage } from './codex-usage';
import { periodHover, periodStatusText, type PeriodOptions } from './usage-hover';

const NOW = new Date(2026, 11, 20, 12).getTime();
const NO_APP: AppUsage = { calls: 0, tokens: 0 };
/** Tokens that cost `cost` dollars at the $10 per million this file prices them at. */
const spent = (cost: number, model = 'priced') => ({
  tokens: cost * 100_000,
  models: { [model]: { input: cost * 100_000, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 } },
});
const costs = pricing({ prices: { priced: { input: 10, output: 10 } } });
const CODEX: CodexUsage = {
  ...spent(8.4),
  limits: [
    { window: '5h', usedPercent: 38, resetsAt: NOW + 3600_000, asOf: NOW - 120_000 },
    { window: '7d', usedPercent: 61, resetsAt: NOW + 4 * 86_400_000, asOf: NOW - 120_000 },
  ],
  periods: { today: spent(8.4), week: spent(61), month: spent(162) },
};
const CLAUDE: ClaudeUsage = {
  ...spent(34.6),
  cachedShare: 0,
  periods: { today: spent(34.6), week: spent(188), month: spent(522) },
};
const options: PeriodOptions = {
  codex: true,
  claude: true,
  claudeUsage: CLAUDE,
  costs,
  window: { history: 'month', monthStart: 1 },
  shows: 'today',
  now: NOW,
  locale: 'en-US',
};
/** The rows of the hover's table, each as its cells. */
const table = (hover: string) =>
  hover
    .replaceAll('&nbsp;', '')
    .split('\n')
    .filter((line) => line.startsWith('|') && !line.startsWith('|:'))
    .map((line) =>
      line
        .slice(1, -1)
        .split(' | ')
        .map((cell) => cell.trim()),
    );

test('the hover has a column for each period, with a total and the tokens behind it', () => {
  const hover = periodHover(CODEX, { calls: 214, tokens: 31_000, models: spent(0.31).models }, options);
  assert.deepEqual(table(hover), [
    ['', 'Today', '7 days', 'This month'],
    ['Codex', '≈ $8.40', '≈ $61', '≈ $162'],
    ['Claude Code', '≈ $35', '≈ $188', '≈ $522'],
    ['**Total**', '**≈ $43**', '**≈ $249**', '**≈ $684**'],
    ['Tokens', '4.3M', '24.9M', '68.4M'],
  ]);
  assert.match(hover, /^\*\*AI usage\*\*\n\nCodex limits ████░░░░░░ 5h 38% · ██████░░░░ 7d 61% until Thu\n\n/);
  assert.match(hover, /This app · 214 calls · 31k tok {2}≈ \$0\.31 since logs were cleared/);
  assert.match(hover, /past days too\. Plans such as Claude Max/);
  assert.match(hover, /Limits as of 2 min ago · Click for Agents$/);
  assert.doesNotMatch(hover, /●|Reading/);
});

test('history of 30 days adds a column', () => {
  const claudeUsage = { ...CLAUDE, periods: { ...CLAUDE.periods, '30days': spent(702) } };
  const hover = periodHover({ ...CODEX, periods: { ...CODEX.periods, '30days': spent(214) } }, NO_APP, {
    ...options,
    claudeUsage,
    window: { history: '30days', monthStart: 1 },
  });
  assert.deepEqual(
    table(hover).map((cells) => cells.at(-1)),
    ['30 days', '≈ $214', '≈ $702', '**≈ $916**', '91.6M'],
  );
});

test('with costs off, or no price for anything, the table holds tokens and no tokens row', () => {
  const rows = [
    ['', 'Today', '7 days', 'This month'],
    ['Codex', '840k', '6.1M', '16.2M'],
    ['Claude Code', '3.5M', '18.8M', '52.2M'],
    ['**Total**', '**4.3M**', '**24.9M**', '**68.4M**'],
  ];
  const off = periodHover(CODEX, NO_APP, { ...options, costs: pricing({ showCost: false }) });
  assert.deepEqual(table(off), rows);
  assert.doesNotMatch(off, /≈|Plans such as/);
  assert.deepEqual(table(periodHover(CODEX, NO_APP, { ...options, costs: pricing({}) })), rows);
  // Beside costs, a period whose models have no price shows its tokens.
  const mixed = { ...CODEX, periods: { ...CODEX.periods, today: spent(8.4, 'unknown') } };
  assert.deepEqual(table(periodHover(mixed, NO_APP, options))[1], ['Codex', '840k tok', '≈ $61', '≈ $162']);
});

test('a period waits until its files are read, and says how far that is', () => {
  const claudeUsage = { ...CLAUDE, periods: { today: spent(34.6), week: spent(188) }, reading: 0.62 };
  const hover = periodHover(CODEX, NO_APP, { ...options, claudeUsage, shows: 'month' });
  assert.deepEqual(table(hover).slice(1), [
    ['Codex', '≈ $8.40', '≈ $61', '≈ $162'],
    ['Claude Code', '≈ $35', '≈ $188', '…'],
    ['**Total**', '**≈ $43**', '**≈ $249**', 'reading'],
    ['Tokens', '4.3M', '24.9M', '…'],
  ]);
  assert.match(hover, /██████░░░░ Reading older session files · 62%/);
  // Until then the status bar stays on today, rather than count up.
  assert.match(
    periodStatusText(CODEX, NO_APP, { ...options, claudeUsage, shows: 'month' }),
    /^\$\(logline-mark\) 4\.3M tok {2}≈ \$43 {2}\$/,
  );
});

test('the status bar can count the month, which the hover marks', () => {
  const pie = '  $(logline-pie-60) Codex 61%';
  assert.equal(periodStatusText(CODEX, NO_APP, options), `$(logline-mark) 4.3M tok  ≈ $43${pie}`);
  const month: PeriodOptions = { ...options, shows: 'month' };
  assert.equal(periodStatusText(CODEX, NO_APP, month), `$(logline-mark) 68.4M tok  ≈ $684 this month${pie}`);
  assert.equal(
    periodStatusText(CODEX, NO_APP, { ...month, costs: pricing({ showCost: false }) }),
    `$(logline-mark) 68.4M tok this month${pie}`,
  );
  const hover = periodHover(CODEX, NO_APP, month);
  assert.deepEqual(table(hover)[0], ['', 'Today', '7 days', 'This month ●']);
  assert.match(hover, /● what the status bar shows · since Dec 1\n/);
  // A billing cycle's own start is named in the column's title.
  const billing = periodHover(CODEX, NO_APP, { ...options, window: { history: 'month', monthStart: 15 } });
  assert.equal(table(billing)[0].at(-1), 'Since Dec 15');
});

test("Copilot's row says plan beside costs, and its tokens without them", () => {
  const midnight = new Date(2026, 11, 20).getTime();
  const copilotSince = (since: number) => (since < midnight ? { tokens: 50_000 } : undefined);
  const row = (more: Partial<PeriodOptions>) =>
    table(periodHover(CODEX, NO_APP, { ...options, copilotSince, ...more })).find(([name]) => name === 'Copilot');
  assert.deepEqual(row({}), ['Copilot', '–', 'plan', 'plan']);
  assert.deepEqual(row({ costs: pricing({ showCost: false }) }), ['Copilot', '–', '50k', '50k']);
  assert.equal(row({ copilotSince: () => undefined }), undefined, 'without a session it has no row');
});

test('with nothing used there is no table, only the app and the offers', () => {
  const none: CodexUsage = { tokens: 0, limits: [], periods: { today: spent(0), week: spent(0), month: spent(0) } };
  const bare: PeriodOptions = { ...options, claude: false, claudeUsage: undefined };
  assert.equal(
    periodHover(none, NO_APP, bare),
    '**AI usage**\n\nTurn on [Claude Code usage](command:logline.enableClaudeUsage)  \nRead on this machine only. Nothing is sent.\n\nClick for Agents',
  );
  assert.equal(periodStatusText(none, NO_APP, bare), '$(logline-mark)');
  assert.equal(periodStatusText(none, { calls: 3, tokens: 9 }, bare), '$(logline-mark) 3 calls');
});
