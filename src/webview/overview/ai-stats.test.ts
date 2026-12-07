import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OverviewAgentSession, OverviewAi } from '../../protocol/overview';
import { NOW, setup, view } from '../../test/overview-harness';
import { ACTIVE_MS, ageText, barPercent, filterSessions, resetText } from './ai-stats';
import { parseState } from './dom';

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

test('a reset says today, tomorrow, a weekday, or a date, by the local calendar', () => {
  const at = (day: number, hour: number) => new Date(2026, 0, day, hour).getTime();
  const now = at(15, 22);
  const time = (value: number) => new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  assert.equal(resetText(at(15, 23), now), `Resets at ${time(at(15, 23))}`);
  assert.equal(resetText(at(16, 9), now), `Resets tomorrow at ${time(at(16, 9))}`);
  const weekday = new Date(at(18, 9)).toLocaleDateString(undefined, { weekday: 'short' });
  assert.equal(resetText(at(18, 9), now), `Resets ${weekday} at ${time(at(18, 9))}`);
  const date = new Date(at(25, 9)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  assert.equal(resetText(at(25, 9), now), `Resets ${date} at ${time(at(25, 9))}`);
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
  for (const expected of ['AI usage', 'Today', 'Claude Code', '1.4M tok', '92% read from cache'])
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
  assert.ok(texts().some((value) => value.startsWith('Resets ')));
  const bar = all().find((node) => node.attributes['aria-label'] === 'Codex 5h limit used')!;
  assert.equal(bar.attributes['aria-valuenow'], '38');
  assert.equal(bar.className, 'meter');
  overview.render(view({ ai: ai({ codex: { window: 'week', usedPercent: 91, resetsAt: NOW + 5 * 86_400_000 } }) }));
  const warn = all().find((node) => node.attributes['aria-label'] === 'Codex week limit used')!;
  assert.equal(warn.className, 'meter full');
});

test('Codex shows its tokens of today, with or without a limit', () => {
  const { overview, texts } = setup();
  overview.render(view({ ai: ai({ codexTokens: 820_000 }) }));
  assert.ok(texts().includes('820k tok'));
  overview.render(view({ ai: ai({ claudeOn: false, claude: undefined, codex: undefined, codexTokens: undefined }) }));
  assert.ok(texts().includes('Codex'));
  assert.ok(texts().includes('0 tok'));
  assert.ok(!texts().some((value) => value.startsWith('Codex ·') || value.startsWith('Resets ')));
});

test('Copilot shows its tokens and sessions of today only when it has some', () => {
  const { overview, texts } = setup();
  overview.render(view());
  assert.ok(!texts().includes('Copilot'));
  overview.render(view({ ai: ai({ copilot: { tokens: 48_000, sessions: 1 } }) }));
  for (const expected of ['Copilot', '48k tok', '1 session today']) assert.ok(texts().includes(expected), expected);
  overview.render(view({ ai: ai({ copilot: { tokens: 5, sessions: 3 } }) }));
  assert.ok(texts().includes('3 sessions today'));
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
  click('show-sessions');
  assert.deepEqual(posted, [{ type: 'command', command: 'showAgentSessions' }]);
  overview.render(view({ ai: ai({ sessionsEnabled: true, sessions: [] }) }));
  assert.ok(texts().includes('No agent sessions in this workspace yet'));
  assert.ok(!all().some((node) => node.className === 'session'));
});

test('each session shows its title, total, bar, what it did, and age, and opens', () => {
  const { overview, key, posted, click, all } = setup();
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
  assert.ok(texts().includes('Stop sharing'));
  assert.ok(texts().includes('Read by Claude Code') && texts().includes('Read by Cursor'));
  click('share');
  overview.render(view({ ai: ai({ sharing: { active: true, sources: 3 } }) }));
  assert.ok(texts().includes('On · 3 sources'));
  overview.render(view({ ai: ai({ sharing: { active: false, sources: 0 }, agents: [] }) }));
  assert.ok(texts().includes('Not sharing'));
  assert.ok(texts().includes('Share with agent'));
  assert.ok(!texts().some((value) => value.startsWith('Read by')));
  click('share');
  assert.deepEqual(posted, [
    { type: 'command', command: 'stopSharing' },
    { type: 'command', command: 'shareWithAgent' },
  ]);
});

const mixed = () => [
  session('a', 100, { agent: 'Claude Code', title: 'Fix checkout', model: 'opus', lastAt: NOW - 60_000 }),
  session('b', 5_000, { agent: 'Codex', title: 'Add retries', model: 'gpt-5', lastAt: NOW - 30 * 60_000 }),
  session('c', 5_000, { agent: 'Codex', title: 'Tidy docs', lastAt: NOW - 2 * 60_000 }),
  session('d', 900, { agent: 'Copilot', title: 'Rename things' }),
];
const withSessions = (saved?: Parameters<typeof setup>[0]) => {
  const harness = setup(saved);
  harness.overview.render(view({ ai: ai({ sessions: mixed() }) }));
  const order = () => harness.keys().filter((name) => name.startsWith('session:'));
  return { ...harness, order };
};

test('the session filters combine: agents, active, search, and sort', () => {
  const none: Parameters<typeof filterSessions>[1] = {
    hiddenAgents: [],
    sessionsActive: false,
    sessionsSort: 'recent',
    sessionsQuery: '',
  };
  const ids = (extra: Partial<typeof none>) => filterSessions(mixed(), { ...none, ...extra }, NOW).map((s) => s.id);
  assert.deepEqual(ids({}), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids({ hiddenAgents: ['Codex'] }), ['a', 'd']);
  assert.deepEqual(ids({ sessionsActive: true }), ['a', 'c']);
  assert.deepEqual(ids({ sessionsQuery: ' CHECK ' }), ['a']);
  assert.deepEqual(ids({ sessionsQuery: 'copilot' }), ['d'], 'the agent matches');
  assert.deepEqual(ids({ sessionsQuery: 'gpt' }), ['b'], 'the model matches');
  assert.deepEqual(ids({ sessionsSort: 'tokens' }), ['c', 'b', 'd', 'a'], 'ties go to the more recent');
  const edge = [session('x', 1, { lastAt: NOW - ACTIVE_MS })];
  assert.equal(filterSessions(edge, { ...none, sessionsActive: true }, NOW).length, 0, 'ten minutes is idle');
});

test('the sessions toolbar lists the filter, Active with its count, and search', () => {
  const { key, texts } = withSessions();
  assert.equal(key('sessions-filter').attributes['aria-label'], 'Filter sessions');
  assert.equal(key('sessions-filter').attributes['aria-haspopup'], 'menu');
  assert.ok(texts().includes('Active · 2'));
  assert.equal(key('sessions-live').attributes['aria-pressed'], 'false');
  assert.equal(key('sessions-search').attributes['aria-label'], 'Search sessions');
  assert.equal(key('sessions-menu'), undefined);
});

test('the toolbar is hidden when sessions are off or there are none', () => {
  const { overview, key } = setup();
  for (const extra of [{ sessionsEnabled: false, sessions: mixed() }, { sessions: [] }]) {
    overview.render(view({ ai: ai(extra) }));
    assert.equal(key('sessions-filter'), undefined);
    assert.equal(key('sessions-live'), undefined);
    assert.equal(key('sessions-search'), undefined);
  }
});

test('Active shows only the active sessions, keeps the count, and is saved', () => {
  const { click, order, key, saves, texts } = withSessions();
  click('sessions-live');
  assert.deepEqual(order(), ['session:a', 'session:c']);
  assert.equal(key('sessions-live').attributes['aria-pressed'], 'true');
  assert.ok(texts().includes('Active · 2'));
  assert.equal(saves.at(-1)!.sessionsActive, true);
  click('sessions-live');
  assert.equal(order().length, 4);
  assert.equal(saves.at(-1)!.sessionsActive, false);
});

test('the sessions menu offers agents with counts, and Sort by', () => {
  const { click, keys, key, focused, texts } = withSessions();
  click('sessions-filter');
  assert.equal(key('sessions-menu').attributes.role, 'menu');
  assert.equal(key('sessions-filter').attributes['aria-expanded'], 'true');
  assert.deepEqual(
    keys().filter((name) => name.startsWith('sessions-menu:')),
    [
      'sessions-menu:agent:Claude Code',
      'sessions-menu:agent:Codex',
      'sessions-menu:agent:Copilot',
      'sessions-menu:sort:recent',
      'sessions-menu:sort:tokens',
    ],
  );
  assert.equal(focused(), 'sessions-menu:agent:Claude Code');
  assert.equal(key('sessions-menu:agent:Codex').attributes.role, 'menuitemcheckbox');
  assert.equal(key('sessions-menu:sort:recent').attributes.role, 'menuitemradio');
  assert.equal(key('sessions-menu:sort:recent').attributes['aria-checked'], 'true');
  assert.ok(texts().includes('Agent') && texts().includes('Sort by'));
});

test('an agent is hidden and shown again, and the menu stays open', () => {
  const { click, order, key, saves } = withSessions();
  click('sessions-filter');
  click('sessions-menu:agent:Codex');
  assert.ok(key('sessions-menu'));
  assert.equal(key('sessions-menu:agent:Codex').attributes['aria-checked'], 'false');
  assert.deepEqual(order(), ['session:a', 'session:d']);
  assert.deepEqual(saves.at(-1)!.hiddenAgents, ['Codex']);
  click('sessions-menu:agent:Codex');
  assert.equal(order().length, 4);
  assert.deepEqual(saves.at(-1)!.hiddenAgents, []);
});

test('Most tokens sorts by tokens, closes the menu, and returns focus', () => {
  const { click, order, key, focused, saves } = withSessions();
  click('sessions-filter');
  click('sessions-menu:sort:tokens');
  assert.equal(key('sessions-menu'), undefined);
  assert.equal(focused(), 'sessions-filter');
  assert.deepEqual(order(), ['session:c', 'session:b', 'session:d', 'session:a']);
  assert.equal(saves.at(-1)!.sessionsSort, 'tokens');
  click('sessions-filter');
  click('sessions-menu:sort:recent');
  assert.deepEqual(order(), ['session:a', 'session:b', 'session:c', 'session:d']);
});

test('bars are relative to the largest session shown', () => {
  const { click, all, key } = withSessions();
  const width = (id: string) => all(key(`session:${id}`)).find((n) => n.className === 'session-fill')!.style.width;
  assert.equal(width('a'), '2%');
  click('sessions-filter');
  click('sessions-menu:agent:Codex');
  assert.equal(width('d'), '100%');
  assert.equal(width('a'), '11.1%');
});

test('search narrows sessions, redraws only the list, closes with Escape, and returns focus', () => {
  const { click, key, order, press, focused, saves, all } = withSessions();
  assert.equal(key('sessions-search-input'), undefined);
  click('sessions-search');
  const input = key('sessions-search-input');
  assert.equal(input.attributes['aria-label'], 'Search sessions');
  assert.equal(input.focusCalls.length, 1);
  assert.equal(key('sessions-search').attributes['aria-pressed'], 'true');
  const toolbar = key('sessions-filter');
  input.value = 'RETRIES';
  input.listeners.get('input')!();
  assert.deepEqual(order(), ['session:b']);
  assert.equal(key('sessions-search-input'), input, 'the input survives');
  assert.equal(key('sessions-filter'), toolbar, 'the toolbar is not redrawn');
  assert.equal(saves.at(-1)!.sessionsQuery, 'RETRIES');
  assert.equal(press('sessions-search-input', 'a'), false);
  assert.equal(press('sessions-search-input', 'Escape'), true);
  assert.equal(key('sessions-search-input'), undefined);
  assert.equal(order().length, 4);
  assert.equal(saves.at(-1)!.sessionsQuery, '');
  assert.equal(focused(), 'sessions-search');
  assert.ok(all().length > 0);
});

test('a saved query opens the sessions search', () => {
  const { key, order } = withSessions({ sessionsQuery: 'docs' });
  assert.equal(key('sessions-search-input').value, 'docs');
  assert.deepEqual(order(), ['session:c']);
});

test('when filters hide everything it says so, and Clear filters brings them back', () => {
  const { click, texts, order, key, saves } = withSessions({
    hiddenAgents: ['Codex'],
    sessionsActive: true,
    sessionsQuery: 'zzz',
  });
  assert.ok(texts().includes('No sessions match'));
  assert.equal(order().length, 0);
  click('sessions-clear-filters');
  assert.equal(order().length, 4);
  assert.deepEqual(
    [saves.at(-1)!.hiddenAgents, saves.at(-1)!.sessionsActive, saves.at(-1)!.sessionsQuery],
    [[], false, ''],
  );
  assert.equal(key('sessions-search-input'), undefined);
});

test('the sessions menu keys: arrows, Escape returns focus, Tab closes', () => {
  const { click, key, press, focused } = withSessions();
  click('sessions-filter');
  const first = key('sessions-menu:agent:Claude Code');
  const last = key('sessions-menu:sort:tokens');
  press('sessions-menu', 'ArrowUp', first);
  assert.equal(last.focusCalls.length, 1);
  press('sessions-menu', 'ArrowDown', last);
  assert.equal(first.focusCalls.length, 2);
  assert.equal(press('sessions-menu', 'Escape', first), true);
  assert.equal(key('sessions-menu'), undefined);
  assert.equal(focused(), 'sessions-filter');
  click('sessions-filter');
  press('sessions-menu', 'Tab');
  assert.equal(key('sessions-menu'), undefined);
});

test('only one menu is open at a time, and an outside click closes either', () => {
  const { click, key, document, focused } = withSessions();
  click('filter');
  assert.ok(key('menu') && !key('sessions-menu'));
  click('sessions-filter');
  assert.ok(key('sessions-menu') && !key('menu'));
  assert.equal(key('filter').attributes['aria-expanded'], 'false');
  assert.equal(document.handlers.get('mousedown')!.size, 1);
  click('filter');
  assert.ok(key('menu') && !key('sessions-menu'));
  click('sessions-filter');
  const press = (name: string) => document.listeners.get('mousedown')!({ target: key(name) });
  press('sessions-menu:sort:recent');
  press('sessions-filter');
  assert.ok(key('sessions-menu'), 'the menu and its button are inside');
  document.listeners.get('mousedown')!({
    target: Object.assign(Object.create(Object.getPrototypeOf(key('menu') ?? key('sessions-menu'))), {
      parent: undefined,
      dataset: {},
    }),
  });
  assert.equal(key('sessions-menu'), undefined);
  assert.equal(document.handlers.get('mousedown')?.size ?? 0, 0);
  click('sessions-filter');
  click('sessions-filter');
  assert.equal(focused(), 'sessions-filter', 'the button closes its menu');
});

test('the sessions menu closes when the sessions go away', () => {
  const { overview, click, key } = withSessions();
  click('sessions-filter');
  overview.render(view({ ai: ai({ sessions: [] }) }));
  assert.equal(key('sessions-menu'), undefined);
});

test('session state is read defensively', () => {
  const defaults = parseState();
  assert.deepEqual(
    [defaults.hiddenAgents, defaults.sessionsActive, defaults.sessionsSort, defaults.sessionsQuery],
    [[], false, 'recent', ''],
  );
  const bad = parseState({
    hiddenAgents: 'x',
    sessionsActive: 'yes',
    sessionsSort: 'size',
    sessionsQuery: 5,
  } as never);
  assert.deepEqual(
    [bad.hiddenAgents, bad.sessionsActive, bad.sessionsSort, bad.sessionsQuery],
    [[], false, 'recent', ''],
  );
  const good = parseState({
    hiddenAgents: ['Codex', 3 as never],
    sessionsActive: true,
    sessionsSort: 'tokens',
    sessionsQuery: 'q',
  });
  assert.deepEqual(
    [good.hiddenAgents, good.sessionsActive, good.sessionsSort, good.sessionsQuery],
    [['Codex'], true, 'tokens', 'q'],
  );
});

const many = (count: number) =>
  Array.from({ length: count }, (_, index) => session(`s${index}`, 1000 * (index + 1), { lastAt: NOW - index * 1000 }));
const ids = (keys: string[]) => keys.filter((name) => name.startsWith('session:'));

test('Today, Sessions, and Sharing are group headers like the Sources groups', () => {
  const { overview, key, keys } = setup();
  overview.render(view({ ai: ai({ sessions: many(3) }) }));
  for (const name of ['Today', 'Sessions', 'Sharing']) {
    const header = key(`group:ai:${name}`);
    assert.equal(header.className, 'group');
    assert.equal(header.attributes['aria-expanded'], 'true');
    assert.equal(header.children[0].className, 'chevron');
  }
  assert.equal(key('group:ai:Today').children.length, 2, 'Today has no badge');
  assert.equal(key('group:ai:Sharing').children.length, 2, 'Sharing has no badge');
  assert.equal(key('group:ai:Sessions').children[2].textContent, '3');
  assert.ok(keys().includes('sessions-filter'));
});

test('the Sessions badge is left out while sessions are off', () => {
  const { overview, key } = setup();
  overview.render(view({ ai: ai({ sessionsEnabled: false }) }));
  assert.equal(key('group:ai:Sessions').children.length, 2);
});

test('the Sessions badge counts the sessions the filters leave', () => {
  const { overview, key, click } = setup({ sessionsActive: true });
  const old = many(3).map((item, index) => (index > 0 ? { ...item, lastAt: NOW - 3_600_000 } : item));
  overview.render(view({ ai: ai({ sessions: old }) }));
  assert.equal(key('group:ai:Sessions').children[2].textContent, '1');
  click('sessions-live');
  assert.equal(key('group:ai:Sessions').children[2].textContent, '3');
});

test('each AI group folds what is under it, and the fold is saved and read back', () => {
  const { overview, key, click, saves, texts } = setup();
  overview.render(view({ ai: ai({ sessions: many(3) }) }));
  click('group:ai:Today');
  assert.deepEqual(saves.at(-1)!.collapsedGroups, ['ai:Today']);
  assert.equal(key('group:ai:Today').attributes['aria-expanded'], 'false');
  assert.ok(!texts().includes('1.4M tok'));
  click('group:ai:Sessions');
  assert.equal(key('session:s0'), undefined);
  assert.equal(key('sessions-filter'), undefined);
  assert.equal(key('sessions-search'), undefined);
  click('group:ai:Sharing');
  assert.equal(key('share'), undefined);
  const saved = saves.at(-1)!;
  assert.deepEqual(saved.collapsedGroups, ['ai:Today', 'ai:Sessions', 'ai:Sharing']);
  const again = setup(parseState(saved));
  again.overview.render(view({ ai: ai({ sessions: many(3) }) }));
  assert.equal(again.key('group:ai:Sessions').attributes['aria-expanded'], 'false');
  assert.equal(again.key('session:s0'), undefined);
  again.click('group:ai:Sessions');
  assert.ok(again.key('session:s0'));
});

test('folding Sessions closes its open menu', () => {
  const { overview, key, click } = setup();
  overview.render(view({ ai: ai({ sessions: many(3) }) }));
  click('sessions-filter');
  assert.ok(key('sessions-menu'));
  click('group:ai:Sessions');
  assert.equal(key('sessions-menu'), undefined);
  click('group:ai:Sessions');
  assert.equal(key('sessions-menu'), undefined);
});

test('an AI group does not share a key or a fold with a Sources group of the same name', () => {
  const { overview, key, click, saves } = setup({ collapsedGroups: ['Files'] });
  overview.render(
    view({
      ai: ai({ sessions: many(1) }),
      local: [{ id: 'f', label: 'a.log', kind: 'file', running: false, events: 1 }],
    }),
  );
  assert.equal(key('group:ai:Sessions').attributes['aria-expanded'], 'true');
  click('group:ai:Today');
  assert.equal(key('group:Files').attributes['aria-expanded'], 'false');
  assert.deepEqual(saves.at(-1)!.collapsedGroups, ['Files', 'ai:Today']);
});

test('the sessions list shows five, then ten more each time, then fewer', () => {
  const { overview, keys, key, click, focused, texts } = setup();
  overview.render(view({ ai: ai({ sessions: many(23) }) }));
  assert.equal(ids(keys()).length, 5);
  assert.ok(texts().includes('Show 10 more'));
  click('sessions-more');
  assert.equal(ids(keys()).length, 15);
  assert.equal(focused(), 'sessions-more');
  assert.ok(texts().includes('Show 8 more'));
  click('sessions-more');
  assert.equal(ids(keys()).length, 23);
  assert.equal(key('sessions-more'), undefined);
  assert.equal(focused(), 'sessions-fewer');
  assert.ok(texts().includes('Show fewer'));
  click('sessions-fewer');
  assert.equal(ids(keys()).length, 5);
  assert.equal(focused(), 'sessions-more');
  assert.equal(key('sessions-fewer'), undefined);
});

test('five or fewer sessions have no Show more or Show fewer', () => {
  const { overview, key } = setup();
  overview.render(view({ ai: ai({ sessions: many(5) }) }));
  assert.equal(key('sessions-more'), undefined);
  assert.equal(key('sessions-fewer'), undefined);
});

test('a changed filter, sort, or search starts the list at five again', () => {
  const { overview, keys, click, key } = setup();
  overview.render(view({ ai: ai({ sessions: many(23) }) }));
  click('sessions-more');
  assert.equal(ids(keys()).length, 15);
  click('sessions-filter');
  click('sessions-menu:sort:tokens');
  assert.equal(ids(keys()).length, 5);
  click('sessions-more');
  click('sessions-live');
  click('sessions-live');
  assert.equal(ids(keys()).length, 5, 'Active on and off is a change too');
  assert.ok(key('sessions-more'));
});

test('a search starts the list at five again', () => {
  const { overview, keys, click, key } = setup();
  overview.render(view({ ai: ai({ sessions: many(23) }) }));
  click('sessions-more');
  assert.equal(ids(keys()).length, 15);
  click('sessions-search');
  const input = key('sessions-search-input');
  input.value = 'Title';
  input.listeners.get('input')!();
  assert.equal(ids(keys()).length, 5);
});

test('bars compare with the largest of all the matches, not only the shown', () => {
  const { overview, key, click } = setup();
  const list = many(23);
  overview.render(view({ ai: ai({ sessions: list }) }));
  const width = (id: string) => String(key(`session:${id}`).children[1].children[0].style.width);
  // Recent order: s0 first with 1000 tokens, the largest, s22 with 23000, is not shown.
  assert.equal(width('s0'), `${barPercent(1000, 23_000)}%`);
  click('sessions-more');
  click('sessions-more');
  assert.equal(width('s0'), `${barPercent(1000, 23_000)}%`);
  assert.equal(width('s22'), '100%');
});

test('ages and the Active count follow the clock, redrawing only when they would read differently', () => {
  const { overview, texts, key, click, tick } = setup();
  overview.render(view({ ai: ai({ sessions: [session('a', 5, { lastAt: NOW - 5_000 })] }) }));
  const first = key('session:a');
  assert.ok(texts().includes('now'));
  assert.ok(texts().includes('Active · 1'));
  tick(10_000);
  assert.equal(key('session:a'), first, 'nothing read differently, so nothing was drawn');
  tick(120_000);
  assert.ok(texts().includes('2m'));
  assert.ok(!texts().includes('now'));
  tick(ACTIVE_MS);
  assert.ok(texts().includes('Active · 0'));
  click('sessions-live');
  assert.ok(texts().includes('No sessions match'));
});

test('the clock does not redraw under a search being typed in or an open menu', () => {
  const { overview, texts, key, click, tick, document } = setup();
  overview.render(view({ ai: ai({ sessions: [session('a', 5, { lastAt: NOW - 5_000 })] }) }));
  click('sessions-search');
  const input = key('sessions-search-input');
  document.activeElement = input;
  tick(120_000);
  assert.ok(texts().includes('now'), 'still the old text');
  assert.equal(key('sessions-search-input'), input);
  document.activeElement = undefined;
  click('sessions-filter');
  assert.ok(texts().includes('2m'), 'opening the menu drew at the time of the press');
  tick(120_000);
  assert.ok(texts().includes('2m'), 'not drawn again under the open menu');
  click('sessions-filter');
  assert.ok(texts().includes('4m'));
});

test('closing the sessions search with its button drops the query', () => {
  const { click, key, order, saves } = withSessions();
  click('sessions-search');
  const input = key('sessions-search-input');
  input.value = 'RETRIES';
  input.listeners.get('input')!();
  assert.deepEqual(order(), ['session:b']);
  click('sessions-search');
  assert.equal(key('sessions-search-input'), undefined);
  assert.equal(order().length, 4);
  assert.equal(saves.at(-1)!.sessionsQuery, '');
});
