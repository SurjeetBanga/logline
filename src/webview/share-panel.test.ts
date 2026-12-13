import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer } from '../test/webview-harness';

const snapshot = {
  type: 'snapshot',
  generation: 100,
  newest: 100,
  events: [],
  columns: [],
  total: 0,
  retained: 0,
  discarded: 0,
  bytes: 0,
  maxBytes: 10000,
  truncated: 0,
  page: 0,
  pages: 1,
  matched: 0,
};
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const sharing = { active: true, scope: 'all', revision: 1, sources: [] };

test('Ask agent opens its panel while sharing or not, and says whether an agent reads what is shared', () => {
  const { get, messages, receive } = viewer();
  get('sharePanel').hidden = true;
  get('shareAgent').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('sharePanel').hidden, false, 'the main part opens the panel');
  get('shareAgent').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('sharePanel').hidden, true, 'and closes it again');
  assert.ok(!messages.some((message) => message.type === 'shareWithAgent'), 'and shares nothing by itself');

  receive({ ...snapshot, agentSharing: sharing, agentAsk: { sharedAt: Date.now(), read: false } });
  assert.equal(get('shareAgent').textContent, 'Shared');
  assert.equal(get('shareAgent').dataset.share, 'on');
  assert.equal(get('shareScope').textContent, 'Sharing all runs');
  assert.match(get('shareScope').title, /existing and new runs/);

  receive({ ...snapshot, agentSharing: sharing, agentClients: ['Codex', 'Claude Code'] });
  assert.equal(get('shareAgent').textContent, 'Shared · Codex reading', 'the latest reader');
  assert.equal(get('shareAgent').dataset.share, 'read');
  assert.equal(get('shareScope').textContent, 'Sharing all runs · read by Codex, Claude Code');

  receive({
    ...snapshot,
    agentSharing: sharing,
    agentSetup: { external: true, copilot: true, connected: [] },
    agentAsk: { sharedAt: Date.now() - 4 * 60_000, read: false },
  });
  assert.equal(get('shareAgent').textContent, 'Shared · no agent has read yet');
  assert.equal(get('shareAgent').dataset.share, 'unread');
  const nudge = get('shareAsk').children[0];
  assert.deepEqual(
    nudge.children.map((child) => child.textContent),
    ['No agent has read this share in 4 minutes', 'Connect Claude Code', 'Copy prompt'],
  );
  nudge.children[1].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectAgent', agent: 'claude' });
  get('search').value = '';
  nudge.children[2].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'askAgent', workflow: 'triage', copy: true });

  receive({ ...snapshot, agentSharing: sharing, agentAsk: { sharedAt: Date.now() - 4 * 60_000, read: true } });
  assert.equal(get('shareAgent').textContent, 'Shared', 'read a while ago is not unread');
  assert.equal(get('shareAsk').children.length, 4, 'the workflows alone');

  receive({ ...snapshot, agentSharing: { active: false, revision: 2, sources: [] } });
  assert.equal(get('shareAgent').textContent, 'Ask agent');
  assert.equal(get('shareAgent').dataset.share, 'off');
  assert.equal(get('shareScope').hidden, true);
});

test('the workflows hand the search to an agent, sharing the chosen scope first', () => {
  const { get, messages, receive } = viewer();
  receive({ ...snapshot, agentSharing: { active: false, revision: 1, sources: [] } });
  const items = get('shareAsk').children;
  assert.deepEqual(
    items.map((item) => item.children[0].textContent),
    ['Fix errors in view', 'Verify my last change', 'Why is this slow?', 'Reproduce production error'],
  );
  assert.equal(items[3].disabled, true);
  assert.equal(items[3].children[1].textContent, 'Needs a connection you allowed agents to fetch from');
  get('search').value = ' level:error ';
  items[0].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'askAgent', workflow: 'triage', query: 'level:error' });
  get('shareScopeRuns').listeners.get('change')!();
  get('search').value = '';
  items[1].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'askAgent', workflow: 'verify', chooseRuns: true });

  receive({
    ...snapshot,
    agentSharing: { active: false, revision: 1, sources: [] },
    connections: [{ id: 'dd', label: 'Datadog', type: 'datadog', mapped: true, agents: true }],
  });
  assert.equal(get('shareAsk').children[3].disabled, false, 'a connection agents may fetch from');
});

test('the fix banner follows the newest fix, with Send back once it is still failing', () => {
  const { get, messages, receive } = viewer();
  const fix = { id: '4', message: 'TypeError: x', agent: 'Claude Code', phase: 'handed' };
  const older = { ...fix, id: '3', message: 'older' };
  receive({ ...snapshot, agentSharing: sharing, agentAsk: { fixes: [fix, older] } });
  const banner = get('fixBanner');
  assert.equal(banner.hidden, false);
  const text = () => banner.children.map((child) => child.textContent);
  assert.deepEqual(text(), ['✦', 'Fixing ‘TypeError: x’ with Claude Code', 'Waiting for changes', 'Show error', '×']);
  receive({ ...snapshot, agentSharing: sharing, agentAsk: { fixes: [{ ...fix, phase: 'failing' }, older] } });
  assert.deepEqual(text().slice(2), ['Still failing', 'Show error', 'Send back', '×']);
  for (const [index, action] of [
    [3, 'show'],
    [4, 'again'],
    [5, 'dismiss'],
  ] as const) {
    banner.listeners.get('click')!({ target: banner.children[index] });
    assert.deepEqual(plain(messages.at(-1)), { type: 'fixAction', id: '4', action });
  }
  receive({ ...snapshot, agentSharing: sharing });
  assert.equal(banner.hidden, true, 'gone once dismissed');
});

test('the Share panel sets what agents read, connects an agent, and allows a connection', () => {
  const { get, messages, receive } = viewer();
  const base = {
    type: 'snapshot',
    generation: 100,
    newest: 100,
    events: [],
    columns: [],
    total: 0,
    retained: 0,
    discarded: 0,
    bytes: 0,
    maxBytes: 10000,
    truncated: 0,
    page: 0,
    pages: 1,
    matched: 0,
  };
  receive({
    ...base,
    agentSharing: { active: false, revision: 1, sources: [] },
    agentSetup: { external: true, copilot: true, connected: ['Claude Code'] },
    agentClients: ['Claude Code'],
    connections: [
      {
        id: 'dd',
        sourceId: 'conn:dd',
        label: 'Datadog · prod',
        type: 'datadog',
        mapped: true,
        sql: false,
        watching: [],
        agents: true,
        tailing: false,
      },
    ],
  });
  get('sharePanel').hidden = true;
  get('shareMenuButton').listeners.get('click')!({ stopPropagation() {} });
  assert.equal(get('sharePanel').hidden, false);
  assert.equal(get('shareState').textContent, 'Off');
  assert.equal(get('shareToggle').textContent, 'Start sharing');
  const agents = get('shareAgentList').children;
  const text = (row: Element) =>
    row.children.map((child) => child.textContent || child.children.map((part) => part.textContent).join(' | '));
  assert.deepEqual(text(agents[0]), ['GitHub Copilot | Built in · reads shared logs from agent chat', 'Ready']);
  assert.deepEqual(
    text(agents[1]),
    ['Claude Code | Set up · reads what you share', 'Connected'],
    'Connected, not Reading, while nothing is shared',
  );
  assert.deepEqual(text(agents[2]), ['Codex | Not set up in this editor yet', 'Connect…']);
  agents[2].children[1].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectAgent', agent: 'codex' });

  assert.equal(get('shareProduction').hidden, false);
  const allow = get('shareConnectionList').children[0].children[1];
  assert.equal(allow.textContent, 'Allowed');
  allow.listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'connectionAgents', connectionId: 'dd', enabled: false });

  get('shareToggle').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'shareWithAgent' });
  const sent = messages.length;
  get('shareScopeRuns').listeners.get('change')!();
  assert.equal(messages.length, sent, 'choosing the scope while not sharing only sets what sharing will share');
  assert.equal(get('shareSpecificRuns').hidden, false);
  get('shareToggle').listeners.get('click')!();
  assert.deepEqual(
    plain(messages.at(-1)),
    { type: 'shareWithAgent', chooseRuns: true },
    'Start sharing shares that scope',
  );

  receive({
    ...base,
    agentSharing: {
      active: true,
      scope: 'selected',
      revision: 2,
      sources: [{ id: 'api', label: 'API', sessions: 2, events: 9, runs: [{}, {}] }],
    },
    agentSetup: { external: false, copilot: false, connected: [] },
  });
  assert.equal(get('shareState').textContent, 'On · 2 runs');
  assert.equal(get('shareToggle').textContent, 'Stop sharing');
  assert.equal(get('shareScopeRuns').checked, true);
  assert.deepEqual(text(get('shareAgentList').children[0]), [
    'GitHub Copilot | Install GitHub Copilot Chat to use it',
    'Not installed',
  ]);
  assert.deepEqual(text(get('shareAgentList').children[1]), [
    'Claude Code | Turn on logline.externalAgents to connect it',
    'Off',
  ]);
  assert.equal(get('shareProduction').hidden, true, 'nothing to allow without a connection');
  get('shareToggle').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'stopSharing' });
  get('statusAction').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'showStatus' });
});
