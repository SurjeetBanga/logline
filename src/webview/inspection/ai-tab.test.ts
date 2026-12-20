import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, aiCallsReply, railSnapshot, sent, viewer } from '../../test/webview-harness';
import { defaultSection, fixMeta } from './ai-sections';

const fix = (extra: Record<string, unknown> = {}) => ({
  id: '7',
  message: 'TypeError: x',
  agent: 'Claude Code',
  phase: 'handed',
  files: 0,
  source: 'api',
  at: Date.UTC(2026, 0, 1, 10, 44),
  ...extra,
});
const sharing = {
  active: true,
  revision: 1,
  scope: 'all',
  sources: [{ id: 'api', label: 'API', sessions: 2, events: 1200, runs: [{}, {}] }],
};

function railButton(get: (id: string) => Element, key: string): Element {
  return get('tabRailList')
    .children.map((child) => child.children[0])
    .find((button) => button?.dataset.railKey === key)!;
}

/** The text of each element, and of each element inside it, depth first. */
const texts = (element: Element): string[] => [element.textContent, ...element.children.flatMap(texts)].filter(Boolean);

/** The text of each section heading, depth first. */
const headings = (element: Element): string[] => [
  ...(element.className.split(' ').includes('ai-heading') ? [element.textContent] : []),
  ...element.children.flatMap(headings),
];

/** The button in the shown section whose text is `text`. */
function button(get: (id: string) => Element, text: string): Element {
  const find = (element: Element): Element | undefined =>
    element.textContent === text ? element : element.children.map(find).find(Boolean);
  const found = find(get('aiSection'));
  assert.ok(found, `no ${text}`);
  return found;
}

const press = (get: (id: string) => Element, text: string) => {
  let stopped = false;
  get('aiSection').listeners.get('click')!({ target: button(get, text), stopPropagation: () => (stopped = true) });
  return stopped;
};

test('the AI tab opens on a fix, else what is shared, else the LLM calls, else Fixes', () => {
  assert.equal(defaultSection({ agentAsk: { fixes: [fix() as never] }, agentSharing: sharing as never }, 3), 'fixes');
  assert.equal(defaultSection({ agentSharing: sharing as never }, 3), 'sharing');
  assert.equal(defaultSection({ agentSharing: { ...sharing, active: false } as never }, 3), 'calls');
  assert.equal(defaultSection(undefined, 0), 'fixes');
  const { get, app, savedStates, messages } = viewer({}, { snapshot: { ...railSnapshot, agentSharing: sharing } });
  get('aiCalls').listeners.get('click')!();
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(get('aiCallsView').dataset.section, 'sharing');
  assert.equal(get('tabRailTitle').textContent, 'AI');
  assert.equal(railButton(get, 'section:sharing').attributes['aria-current'], 'true');
  assert.equal(railButton(get, 'section:sharing').querySelector('.rail-meta')?.textContent, 'On');
  // The section chosen is remembered, and wins over what the data suggests.
  railButton(get, 'section:fixes').listeners.get('click')!();
  assert.equal(get('aiCallsView').dataset.section, 'fixes');
  assert.deepEqual(
    messages.filter((message) => message.type === 'panelAction').map((message) => message.action),
    ['ai_fixes'],
    'a section chosen in the rail is counted; the one the tab opened on is not',
  );
  assert.equal(savedStates.at(-1)?.aiSection, 'fixes');
  const reopened = viewer(
    { view: 'aiCalls', aiSection: 'fixes' },
    { snapshot: { ...railSnapshot, agentSharing: sharing } },
  );
  assert.equal(reopened.get('aiCallsView').dataset.section, 'fixes');
});

test('Fixes shows each error handed to an agent with where it stands, and acts on it', () => {
  const failing = fix({ id: '8', message: 'Timeout', phase: 'failing', occurrences: 3, settledAt: fix().at + 60_000 });
  const fixed = fix({ id: '9', message: 'Card declined', phase: 'fixed', events: 40, errors: 0 });
  const { get, messages, receive } = viewer({}, { snapshot: { ...railSnapshot, agentAsk: { fixes: [fix()] } } });
  get('aiCalls').listeners.get('click')!();
  assert.equal(get('aiCallsView').dataset.section, 'fixes');
  assert.equal(get('aiSection').hidden, false);
  assert.match(get('aiCallsStatus').textContent, /^Errors handed to an agent/);
  assert.equal(railButton(get, 'section:fixes').querySelector('.rail-meta')?.textContent, '1');
  receive({ ...railSnapshot, agentAsk: { fixes: [fix(), failing, fixed] } });
  const cards = get('aiSection').children;
  assert.deepEqual(
    cards.map((card) => [card.dataset.phase, card.children[0].textContent, card.children[1].children[0].textContent]),
    [
      ['handed', 'Fixing', 'TypeError: x'],
      ['failing', 'Still failing', 'Timeout'],
      ['fixed', 'Fixed locally', 'Card declined'],
    ],
  );
  assert.deepEqual(
    cards.map((card) => card.children[2].children.map((action) => action.textContent)),
    [
      ['Show error', 'Dismiss'],
      ['Show error', 'Send back', 'Dismiss'],
      ['Show error', 'Review', 'Dismiss'],
    ],
    'Send back once it is still failing, Review once it is fixed',
  );
  for (const [card, index, action] of [
    [0, 0, 'show'],
    [1, 1, 'again'],
    [2, 1, 'changes'],
    [2, 2, 'dismiss'],
  ] as const) {
    get('aiSection').listeners.get('click')!({ target: cards[card].children[2].children[index] });
    assert.deepEqual(sent(messages).at(-1), { type: 'fixAction', id: ['7', '8', '9'][card], action });
  }
  receive({ ...railSnapshot });
  const [title, line] = get('aiSection').children[0].children[0].children;
  assert.equal(title.textContent, 'No fixes yet');
  assert.match(line.textContent, /^Choose Fix on an error row, or Ask agent → Fix errors in view/);
  assert.equal(get('aiCallsStatus').textContent, 'No fixes yet', 'the status announces the empty list');
});

test('a fix says where it came from, its agent, when it started and settled, and what it is doing', () => {
  const at = new Date(2026, 0, 1, 10, 44).getTime();
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  assert.equal(
    fixMeta(fix({ at, phase: 'changed', files: 2, rerun: true }) as never),
    `api · Claude Code · started ${time(at)} · 2 files changed · rerunning api soon`,
  );
  assert.equal(
    fixMeta(fix({ at, phase: 'failing', occurrences: 3, settledAt: at + 420_000 }) as never),
    `api · Claude Code · started ${time(at)} · Still failing at ${time(at + 420_000)} · happened 3 more times in api`,
  );
});

test('Sharing says what is shared and since when, which agents read it, and changes or stops it', () => {
  const now = Date.now();
  const shared = {
    ...railSnapshot,
    agentSharing: sharing,
    agentSetup: { external: true, copilot: true, connected: ['Claude Code'] },
    agentClients: ['Claude Code'],
    agentAsk: { sharedAt: now - 600_000, readers: [{ agent: 'Claude Code', at: now - 120_000 }] },
  };
  const { get, messages, receive } = viewer({ aiSection: 'sharing' }, { snapshot: shared });
  get('aiCalls').listeners.get('click')!();
  const all = () => texts(get('aiSection'));
  assert.ok(all().includes('Sharing'), 'the card says sharing is on');
  assert.ok(all().includes('Everything captured in this window, and what comes next'));
  assert.ok(
    all().some((text) => /^Since .+ · 2 runs · 1,200 events$/.test(text)),
    'since when, and the runs and events in all',
  );
  for (const text of ['API', '2 runs', '1,200 events']) assert.ok(all().includes(text), `the source's ${text}`);
  assert.ok(all().includes('Last read 2m ago'), 'when the agent last read');
  assert.ok(all().includes('Reading'));
  assert.equal(railButton(get, 'section:sharing').querySelector('.rail-meta')?.textContent, '1', 'agents reading');
  assert.equal(press(get, 'Change scope'), true, 'the click does not reach the document and close Ask agent');
  assert.equal(get('sharePanel').hidden, false, 'Change scope opens Ask agent');
  press(get, 'Stop sharing');
  assert.deepEqual(sent(messages).at(-1), { type: 'stopSharing' });
  const connect = button(get, 'Connect Codex');
  assert.equal(connect.dataset.action, undefined);
  connect.listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'connectAgent', agent: 'codex' });
  // Nothing shared: a way to start, and agents connected rather than reading.
  receive({ ...shared, agentSharing: { active: false, revision: 2, sources: [] }, agentAsk: undefined });
  assert.ok(all().includes('Nothing is shared'));
  assert.ok(all().includes('Off'));
  assert.ok(all().includes('Connected'));
  assert.ok(!all().includes('Reading'));
  press(get, 'Start sharing');
  assert.deepEqual(
    sent(messages).at(-1),
    { type: 'shareWithAgent' },
    'everything is shared, without opening Ask agent',
  );
});

test('Ask agent links to Sharing, which lists the connections agents may fetch from with Allow', () => {
  const connection = { id: 'dd', label: 'Datadog · prod', type: 'datadog', mapped: true, agents: true };
  const unmapped = { ...connection, id: 'pg', label: 'Postgres', mapped: false, agents: false };
  const { get, dom, messages, receive, savedStates } = viewer(
    { aiSection: 'calls' },
    { snapshot: { ...railSnapshot, connections: [connection, unmapped] } },
  );
  get('sharePanel').hidden = false;
  get('shareSettings').listeners.get('click')!();
  assert.equal(get('sharePanel').hidden, true);
  assert.equal(get('aiCallsView').dataset.section, 'sharing', 'opens the AI tab on Sharing');
  assert.ok(!sent(messages).some((message) => message.type === 'aiCalls'), 'without drawing LLM calls first');
  assert.equal(dom.activeElement, button(get, 'Start sharing'), 'with focus on its first action');
  assert.notEqual(savedStates.at(-1)?.aiSection, 'sharing', 'a link is not a choice the tab remembers');
  const all = () => texts(get('aiSection'));
  const heading = () => headings(get('aiSection')).find((text) => text !== 'Agents');
  assert.equal(heading(), 'Connections agents may fetch from');
  assert.ok(all().includes('Datadog · prod'));
  assert.ok(!all().includes('Postgres'), 'a database without a log table cannot be fetched from');
  press(get, 'Allowed');
  assert.deepEqual(sent(messages).at(-1), { type: 'connectionAgents', connectionId: 'dd', enabled: false });
  receive({ ...railSnapshot, connections: [{ ...connection, agents: false }] });
  press(get, 'Allow');
  assert.deepEqual(sent(messages).at(-1), { type: 'connectionAgents', connectionId: 'dd', enabled: true });
  receive({ ...railSnapshot, connections: [unmapped] });
  assert.equal(heading(), undefined, 'nothing to allow');
  get('aiCalls').listeners.get('click')!();
  assert.equal(get('aiCallsView').dataset.section, 'calls', 'the tab opens on its own choice again');
});

test('Selected runs are said as runs, the rest staying private', () => {
  const { get } = viewer(
    { aiSection: 'sharing' },
    { snapshot: { ...railSnapshot, agentSharing: { ...sharing, scope: 'selected' } } },
  );
  get('aiCalls').listeners.get('click')!();
  assert.ok(texts(get('aiSection')).includes('2 runs picked; later commands stay private'));
});

test('Agent sessions lists each session with its tokens and calls, and opens its run in Logs', () => {
  const { get, app, messages, receive } = viewer({}, { snapshot: railSnapshot });
  get('aiCalls').listeners.get('click')!();
  assert.deepEqual(
    sent(messages).find((message) => message.type === 'agentSessions'),
    { type: 'agentSessions' },
  );
  railButton(get, 'section:sessions').listeners.get('click')!();
  assert.equal(get('aiSection').children[0].textContent, 'Loading…');
  receive({ type: 'agentSessions', enabled: false, sessions: [] });
  assert.ok(texts(get('aiSection')).includes('Agent sessions are off'));
  assert.equal(get('aiCallsStatus').textContent, 'Agent sessions are off', 'the status announces why none show');
  assert.equal(railButton(get, 'section:sessions').querySelector('.rail-meta')?.textContent, 'Off');
  press(get, 'Show agent sessions…');
  assert.deepEqual(sent(messages).at(-1), { type: 'showAgentSessions' });
  receive({ type: 'agentSessions', enabled: true, sessions: [] });
  assert.ok(texts(get('aiSection')).includes('No agent sessions yet'));
  assert.equal(get('aiCallsStatus').textContent, 'No agent sessions yet');
  const session = {
    id: 'run-b',
    serverId: 'api',
    agent: 'Claude Code',
    title: 'Fix checkout',
    model: 'claude-opus-4-5',
    tokens: { input: 40_000, output: 8_200, cached: 1000 },
    toolCalls: 31,
    failedCalls: 2,
    lastAt: Date.now(),
  };
  receive({ type: 'agentSessions', enabled: true, sessions: [session] });
  assert.equal(railButton(get, 'section:sessions').querySelector('.rail-meta')?.textContent, '1');
  const [table] = get('aiSection').children;
  const row = table.children[1].children[0];
  assert.deepEqual(
    row.children.map((cell) => cell.textContent),
    ['Fix checkout', 'Claude Code', '48k', '31', '2', 'now'],
  );
  assert.match(row.children[4].className, /ai-failed/, 'failed calls stand out');
  assert.match(get('aiCallsStatus').textContent, /^Claude Code, Codex, and Copilot sessions/);
  // A session with a cost adds a Cost column at the end, and its tooltip breaks the cost down.
  const cost = { total: 22.1, input: 1.65, output: 0.76, cacheRead: 6.14, cacheWrite: 13.55 };
  receive({
    type: 'agentSessions',
    enabled: true,
    sessions: [
      { ...session, cost },
      { ...session, id: 'run-c', agent: 'Copilot' },
    ],
    costNote: 'At API prices of 2026-12-19',
  });
  const priced = get('aiSection').children[0];
  assert.equal(priced.children[0].children[0].children.at(-1)?.textContent, 'Cost');
  const [first, second] = priced.children[1].children;
  assert.deepEqual([first.children.at(-1)?.textContent, second.children.at(-1)?.textContent], ['≈ $22', '']);
  assert.match(
    first.title,
    /\nCost\t≈ \$22\n\t\$1\.65 in · \$0\.76 out\n\t\$6\.14 cache reads · \$14 cache writes\n.*\nAt API prices of 2026-12-19\.\nShow its run in Logs\.$/s,
  );
  receive({ type: 'agentSessions', enabled: true, sessions: [session] });
  let prevented = false;
  get('aiSection').listeners.get('keydown')!({ key: 'Enter', target: row, preventDefault: () => (prevented = true) });
  assert.equal(prevented, true);
  assert.equal(app.views.active(), 'logs');
  assert.equal(app.state.selectedServer, 'api');
  assert.equal(app.state.selectedSession, 'run-b', 'its run is chosen');
});

test('a call opened from elsewhere shows among the LLM calls, whatever section was shown', () => {
  const { get, app, dom, receive } = viewer(
    {},
    { snapshot: { ...railSnapshot, aiCalls: { calls: 1, revision: 1 }, agentAsk: { fixes: [fix()] } } },
  );
  get('aiCalls').listeners.get('click')!();
  assert.equal(get('aiCallsView').dataset.section, 'fixes');
  get('logsTab').listeners.get('click')!();
  app.traceView.show('t1');
  receive({
    type: 'trace',
    trace: {
      traceId: 't1',
      durationMs: 10,
      services: ['agent'],
      errors: 0,
      omitted: 0,
      hotspots: [],
      logs: [],
      spans: [
        {
          spanId: 's1',
          name: 'chat gpt-4o',
          service: 'agent',
          kind: 'client',
          offsetMs: 0,
          durationMs: 10,
          selfMs: 10,
          depth: 0,
          error: false,
          critical: true,
          attributes: {},
          events: [],
          genAi: { kind: 'model', label: 'gpt-4o', inputTokens: 4, outputTokens: 2 },
        },
      ],
    },
  });
  const chip = get('traceRows').children[0].children[0].children[0].children[1];
  get('traceRows').listeners.get('click')!({ target: chip });
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(get('aiCallsView').dataset.section, 'calls');
  assert.equal(get('aiSection').hidden, true);
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  railButton(get, 'section:fixes').listeners.get('click')!();
  assert.equal(dom.body.dataset.inspector, undefined, 'another section closes the call');
});

test('Sharing opened from Ask agent replaces the LLM calls and closes the call shown', () => {
  const { get, dom, receive } = viewer(
    { aiSection: 'calls' },
    { snapshot: { ...railSnapshot, aiCalls: { calls: 3, revision: 1 } } },
  );
  get('aiCalls').listeners.get('click')!();
  receive(aiCallsReply());
  get('aiCallRows').listeners.get('click')!({ target: get('aiCallRows').children[0] });
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  get('shareSettings').listeners.get('click')!();
  assert.equal(get('aiCallsView').dataset.section, 'sharing');
  assert.equal(dom.body.dataset.inspector, undefined, 'the call closes with its list');
});
