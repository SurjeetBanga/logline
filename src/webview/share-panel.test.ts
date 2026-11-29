import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer } from '../test/webview-harness';

test('the main sharing button ignores view filters and stops active sharing', () => {
  const { get, messages, receive, app } = viewer();
  app.state.selectedServer = 'api';
  get('server').value = 'api';
  // The run picker is a custom popover; sharing still reads the viewer state
  // independently of the current source/run filters.
  app.state.selectedSession = 'selected-run';
  get('shareAgent').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'shareWithAgent' });
  receive({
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
    agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
  });
  assert.equal(get('shareAgent').textContent, 'Stop sharing');
  assert.equal(get('shareAgent').attributes['aria-pressed'], 'true');
  assert.equal(get('shareScope').hidden, false);
  assert.equal(get('shareScope').textContent, 'Sharing all runs');
  assert.match(get('shareScope').title, /existing and new runs/);
  receive({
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
    agentSharing: { active: true, scope: 'all', revision: 1, sources: [] },
    agentClients: ['Claude Code', 'Codex'],
  });
  assert.equal(get('shareScope').textContent, 'Sharing all runs · read by Claude Code, Codex');
  get('shareAgent').listeners.get('click')!();
  assert.equal(messages.at(-1)?.type, 'stopSharing');
  receive({
    type: 'snapshot',
    generation: 101,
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
    agentSharing: { active: false, revision: 2, sources: [] },
  });
  assert.equal(get('shareAgent').textContent, 'Share with agent');
  assert.equal(get('shareScope').hidden, true);
});

test('the Share panel sets what agents read, connects an agent, and allows a connection', () => {
  const { get, messages, receive } = viewer();
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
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
  assert.deepEqual(text(agents[1]), ['Claude Code | Read shared logs in the last few minutes', 'Reading']);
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
  get('shareAgent').listeners.get('click')!();
  assert.deepEqual(
    plain(messages.at(-1)),
    { type: 'shareWithAgent', chooseRuns: true },
    'the button shares that scope',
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
