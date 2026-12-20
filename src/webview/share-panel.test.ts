import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer } from '../test/webview-harness';
import { agentRows, nextStep } from './share-panel';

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

  receive({ ...snapshot, agentSharing: sharing, agentAsk: { sharedAt: Date.now() } });
  assert.equal(get('shareAgent').textContent, 'Shared');
  assert.equal(get('shareAgent').dataset.share, 'on');
  assert.equal(get('shareScope').textContent, 'Sharing all runs');
  assert.match(get('shareScope').title, /existing and new runs/);

  receive({ ...snapshot, agentSharing: sharing, agentClients: ['Codex', 'Claude Code'] });
  assert.equal(get('shareAgent').textContent, 'Shared · Codex reading', 'the latest reader');
  assert.equal(get('shareAgent').dataset.share, 'read');
  assert.equal(get('shareScope').textContent, 'Sharing all runs · read by Codex, Claude Code');

  receive({ ...snapshot, agentSharing: sharing, agentAsk: { sharedAt: Date.now() - 60 * 60_000 } });
  assert.equal(get('shareAgent').textContent, 'Shared', 'a share nobody has read stays plain');
  assert.equal(get('shareAgent').dataset.share, 'on');
  assert.equal(get('shareAsk').children.length, 3, 'the workflows alone');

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
    items.map((item) => item.textContent),
    ['Fix errors in view', 'Verify my last change', 'Why is this slow?'],
    'no Reproduce production error without a connection agents may fetch from',
  );
  assert.equal(
    items[0].title,
    'Group the errors in view and find the likeliest cause. Shares what is chosen under Sharing first.',
  );
  receive({ ...snapshot, applyQuery: 'level:error', agentSharing: { active: false, revision: 1, sources: [] } });
  get('search').value = 'service:api';
  items[0].listeners.get('click')!();
  assert.deepEqual(
    plain(messages.at(-1)),
    { type: 'askAgent', workflow: 'triage', query: 'level:error' },
    'the applied search, not what is typed but not entered',
  );
  get('shareScopeRuns').listeners.get('change')!();
  receive({ ...snapshot, applyQuery: '', agentSharing: { active: false, revision: 1, sources: [] } });
  items[1].listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'askAgent', workflow: 'verify', chooseRuns: true });

  receive({
    ...snapshot,
    agentSharing: { active: false, revision: 1, sources: [] },
    connections: [{ id: 'dd', label: 'Datadog', type: 'datadog', mapped: true, agents: true }],
  });
  assert.equal(get('shareAsk').children[3].textContent, 'Reproduce production error', 'once agents may fetch');
  receive({ ...snapshot, agentSharing: sharing });
  assert.equal(get('shareAsk').children[0].title, 'Group the errors in view and find the likeliest cause');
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

test('the Share panel sets what agents read, starts and stops sharing, and links to the agents', () => {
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
  assert.equal(get('shareRunsHint').hidden, false, 'Specific runs says what it leaves out before sharing');
  assert.equal(get('shareRunsHint').textContent, 'Choose runs; later commands stay private');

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
  assert.equal(get('shareState').textContent, 'On');
  assert.equal(get('shareToggle').textContent, 'Stop sharing');
  assert.equal(get('shareScopeRuns').checked, true);
  assert.equal(get('shareRunsHint').hidden, false);
  assert.equal(get('shareRunsHint').textContent, '2 runs shared; later commands stay private');
  receive({ ...base, agentSharing: { active: true, scope: 'all', revision: 3, sources: [] } });
  assert.equal(get('shareRunsHint').hidden, true, 'nothing to say while everything is shared');
  get('shareToggle').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'stopSharing' });
  get('statusAction').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'showStatus' });
  get('sharePanel').hidden = false;
  get('shareSettings').listeners.get('click')!();
  assert.equal(get('sharePanel').hidden, true, 'Agents and connections closes the panel');
});

test('each agent says the step it misses, from set up to read, with a button for it', () => {
  const setup = (stages: Record<string, string>, extra: Record<string, unknown> = {}) =>
    ({ external: true, copilot: true, connected: ['Claude Code', 'Codex'], stages, ...extra }) as never;
  const rows = agentRows(setup({ 'Claude Code': 'not_registered', Codex: 'not_started' }), [], true);
  assert.deepEqual(
    rows.map((row) => [row.name, row.state?.text, row.step?.label]),
    [
      ['GitHub Copilot', 'Ready', 'Ask Copilot'],
      ['Claude Code', 'Not registered', 'Set Up Again'],
      ['Codex', 'Set up', 'Ask Codex'],
    ],
  );
  assert.match(rows[1].detail, /MCP server is not registered/);
  assert.match(rows[2].detail, /a new session loads Logline/);
  assert.deepEqual(rows[2].step, {
    action: 'ask',
    agent: 'codex',
    label: 'Ask Codex',
    title: 'Open a new Codex session on the errors in view; a new session loads Logline',
  });

  const idle = agentRows(setup({ 'Claude Code': 'connected', Codex: 'not_started' }), [], false);
  assert.deepEqual(
    idle.map((row) => [row.name, row.state?.text, row.step?.label]),
    [
      ['GitHub Copilot', 'Ready', undefined],
      ['Claude Code', 'Connected', undefined],
      ['Codex', 'Set up', undefined],
    ],
    'nothing to ask while nothing is shared',
  );

  const cursor = (stage?: string, readers: string[] = []) =>
    agentRows(setup(stage ? { Cursor: stage } : {}, { host: 'Cursor', connected: [] }), readers, true)[1];
  assert.equal(cursor('not_started').step?.label, 'Reload Window');
  assert.match(cursor('not_started').detail, /has not started Logline: turn it on in its MCP settings, or reload/);
  assert.equal(cursor('connected').step?.label, 'Copy Prompt');
  assert.equal(cursor('connected').detail, "Connected · hasn't read yet");
  assert.equal(cursor('connected', ['cursor-vscode']).state?.text, 'Reading');
  assert.equal(cursor().connect, 'host');
});

test('while sharing and no agent reads, the panel names the step to take first, and takes it', () => {
  const { get, messages, receive } = viewer();
  const setUp = (stages: Record<string, string>, clients: string[] = []) =>
    receive({
      ...snapshot,
      agentSharing: sharing,
      agentClients: clients,
      agentSetup: { external: true, copilot: true, connected: ['Claude Code'], host: 'Cursor', stages },
    });
  setUp({ Cursor: 'not_started', 'Claude Code': 'connected' });
  assert.equal(get('shareNext').hidden, false);
  assert.match(get('shareNextText').textContent, /^No agent has read yet\. Cursor: Added · Cursor has not started/);
  assert.equal(get('shareNextStep').textContent, 'Reload Window');
  get('shareNextStep').listeners.get('click')!();
  assert.deepEqual(plain(messages.at(-1)), { type: 'reloadWindow' });

  setUp({ Cursor: 'connected', 'Claude Code': 'connected' });
  assert.equal(get('shareNextStep').textContent, 'Copy Prompt', "the editor's own agent first");
  setUp({ Cursor: 'not_set_up', 'Claude Code': 'connected' });
  assert.equal(get('shareNextStep').textContent, 'Ask Claude Code', 'an agent set up comes before Copilot');
  get('shareNextStep').listeners.get('click')!();
  const { query: _query, ...asked } = plain(messages.at(-1));
  assert.deepEqual(asked, { type: 'askAgent', workflow: 'triage', agent: 'claude' }, 'with the search applied');

  setUp({ 'Claude Code': 'connected' }, ['Claude Code']);
  assert.equal(get('shareNext').hidden, true, 'an agent reads');
  receive({ ...snapshot, agentSharing: { active: false, revision: 2, sources: [] } });
  assert.equal(get('shareNext').hidden, true, 'nothing is shared');
});

test('with no agent set up and no Copilot, the step is to connect one', () => {
  const step = nextStep(agentRows({ external: true, copilot: false, connected: [] }, [], true));
  assert.equal(step?.step.label, 'Connect Claude Code');
  assert.equal(step?.detail, 'No agent is set up to read what you share');
  assert.equal(
    nextStep(agentRows({ external: true, copilot: true, connected: [] }, ['GitHub Copilot'], true)),
    undefined,
  );
});
