import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentUse } from '../../protocol/overview';
import { daysBetween, shownSpan, spanTitle, useBars, useLine } from './usage-bars';
import type { UsageCalendar, UsageSpan } from './usage-ledger';

const calendar: UsageCalendar = {
  today: '2026-12-20',
  spans: [
    { period: 'today', from: '2026-12-20' },
    { period: 'week', from: '2026-12-14' },
    { period: 'month', from: '2026-12-01' },
  ],
};
const week = calendar.spans[1];
const month = calendar.spans[2];
const day = (name: string, tokens: number, cost?: number) => ({
  day: name,
  tokens,
  ...(cost === undefined ? {} : { cost }),
});
const use = (days: AgentUse['days'], tokens: number, cost?: number): AgentUse => ({
  tokens: 0,
  days,
  periods: { week: { tokens, ...(cost === undefined ? {} : { cost }) } },
});

test('the period asked for is shown, or the month when it is not read, or none when only today is', () => {
  assert.equal(shownSpan(calendar, 'week'), week);
  assert.equal(shownSpan(calendar, '30days'), month);
  assert.equal(shownSpan(undefined, 'month'), undefined);
});

test('the days of a period are every calendar day, over months, years, and clock changes', () => {
  assert.deepEqual(daysBetween('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.deepEqual(daysBetween('2026-12-20', '2026-12-20'), ['2026-12-20']);
  const before = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    // 8 March 2026 lasts 23 hours there, and 1 November 25.
    assert.deepEqual(daysBetween('2026-03-07', '2026-03-09'), ['2026-03-07', '2026-03-08', '2026-03-09']);
    assert.deepEqual(daysBetween('2026-10-31', '2026-11-02'), ['2026-10-31', '2026-11-01', '2026-11-02']);
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('a period is named, and a month that starts on a billing day by that day', () => {
  assert.deepEqual(
    calendar.spans.map((span) => spanTitle(span, 'en-US')),
    ['Today', '7 days', 'This month'],
  );
  assert.equal(spanTitle({ period: 'month', from: '2026-12-05' }, 'en-US'), 'Since Dec 5');
  assert.equal(spanTitle({ period: '30days', from: '2026-11-21' }, 'en-US'), '30 days');
});

test('the line gives the tokens, the period, and the cost, or how far the older files are read', () => {
  const periods = { month: { tokens: 786e6, cost: 522 }, week: { tokens: 1200 } };
  assert.equal(useLine({ tokens: 1, periods }, month, 'en-US'), '786M · this month · ≈ $522');
  assert.equal(useLine({ tokens: 1, periods }, week, 'en-US'), '1.2k · 7 days');
  const billing: UsageSpan = { period: 'month', from: '2026-12-05' };
  assert.equal(useLine({ tokens: 1, periods }, billing, 'en-US'), '786M · since Dec 5 · ≈ $522');
  assert.equal(useLine({ tokens: 1, periods: {}, reading: 0.629 }, month), 'reading older files · 62%');
  assert.equal(useLine({ tokens: 1 }, month), 'reading older files · 0%');
});

test('each day has a bar, all agents to one scale of cost, with the day, cost, and tokens in its tip', () => {
  const agents = [
    { name: 'Claude Code', use: use([day('2026-12-16', 100e6, 66), day('2026-12-20', 52.1e6, 33)], 152.1e6, 99) },
    { name: 'Codex', use: use([day('2026-12-14', 900e6, 16.5), day('2026-11-30', 5, 500)], 900e6, 16.5) },
  ];
  const bars = useBars(agents, week, calendar.today, 'en-US');
  const claude = bars.get('Claude Code')!;
  assert.deepEqual(
    claude.days.map(({ share }) => share),
    [0, 0, 1, 0, 0, 0, 0.5],
  );
  assert.equal(claude.days[6].tip, 'Sun, Dec 20 · ≈ $33 · 52.1M tok');
  assert.equal(claude.days[5].tip, 'Sat, Dec 19 · no use');
  assert.equal(claude.from, 'Dec 14');
  assert.equal(claude.busiest, 'busiest Dec 16 ≈ $66');
  assert.equal(claude.label, 'Claude Code, cost per day, 7 days, ≈ $99 in all');
  // Codex's many cached tokens cost less, and what it cost before the period counts for nothing.
  assert.deepEqual(
    bars.get('Codex')!.days.map(({ share }) => share),
    [0.25, 0, 0, 0, 0, 0, 0],
  );
});

test('without a cost for every agent the bars compare tokens, and an agent without use has none', () => {
  const agents = [
    { name: 'Claude Code', use: use([day('2026-12-20', 100, 2)], 100, 2) },
    { name: 'Codex', use: use([day('2026-12-19', 400)], 400) },
    { name: 'Idle', use: use([], 0) },
    { name: 'Reading', use: { tokens: 5, periods: {}, reading: 0.5, days: [day('2026-12-20', 1e9)] } },
  ];
  const bars = useBars(agents, week, calendar.today, 'en-US');
  assert.deepEqual([...bars.keys()], ['Claude Code', 'Codex']);
  assert.equal(bars.get('Claude Code')!.days[6].share, 0.25);
  assert.equal(bars.get('Claude Code')!.days[6].tip, 'Sun, Dec 20 · ≈ $2.00 · 100 tok');
  assert.equal(bars.get('Claude Code')!.busiest, 'busiest Dec 20 100 tok');
  assert.equal(bars.get('Codex')!.days[5].share, 1);
  assert.equal(bars.get('Codex')!.days[5].tip, 'Sat, Dec 19 · 400 tok');
  assert.equal(bars.get('Codex')!.label, 'Codex, tokens per day, 7 days, 400 tok in all');
  assert.equal(useBars([], week, calendar.today).size, 0);
});
