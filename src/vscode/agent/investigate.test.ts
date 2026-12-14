import assert from 'node:assert/strict';
import test from 'node:test';
import type * as vscode from 'vscode';
import type { AgentShareStatus } from '../../core/agents/agent-types';
import { LogStore } from '../../core/log-store';
import type { SessionSummary } from '../../core/types';
import { FakeMemento, fakeVscode, partial } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

interface Options {
  copilot?: boolean;
  connected?: string[];
  shared?: boolean;
  /** The source shared, when it is. */
  sharedSource?: string;
  pick?: string;
  /** Extensions installed, by id. */
  installed?: string[];
  /** The production connections the share status lists. */
  connections?: AgentShareStatus['connections'];
  /** Whether the user goes ahead when Logline asks to connect an agent; no connecting at all unless given. */
  connects?: boolean;
}

function harness(options: Options = {}) {
  const fake = fakeVscode();
  if (options.copilot) fake.installed.add('GitHub.copilot-chat');
  for (const id of options.installed ?? []) fake.installed.add(id);
  fake.workspace.folders = ['/w'];
  const commands = fake.commands.registered;
  const messages = fake.messages.said;
  const terminals = fake.terminals;
  const chats: string[] = [];
  const shares: [string[], number | undefined, string[] | undefined][] = [];
  const queries: string[] = [];
  const state = new FakeMemento();
  let warningAnswer: string | undefined;
  fake.messages.answer = (notice) => (notice.severity === 'warning' ? warningAnswer : undefined);
  fake.prompts.pick = (items: { label: string }[]) => items.find((item) => item.label === options.pick) ?? items[0];
  // The runs shared, by source: the source given has one run, `run-1` for api.
  const source = options.sharedSource ?? 'api';
  let shared = new Map<string, Set<string>>(
    options.shared === false ? [] : [[source, new Set([source === 'api' ? 'run-1' : `${source}-run`])]],
  );
  const added: { sourceId: string; sessionId: string }[][] = [];
  const store = new LogStore(1000, 10 * 1024 * 1024);
  const runs: SessionSummary[] = [];
  for (const module of ['./investigate', './agent-setup', './agent-session'])
    delete require.cache[require.resolve(module)];
  const { Investigator } = withVscode(fake.vscode, () => require('./investigate') as typeof import('./investigate'));
  const status = (): AgentShareStatus =>
    shared.size
      ? {
          active: true,
          shareId: 'share-1',
          revision: 1,
          scope: 'selected',
          sources: [...shared].map(([id, runs]) => ({
            id,
            runs: [...runs].filter((run) => run !== '*').map((run) => ({ id: run })),
          })) as never,
          connections: options.connections,
        }
      : { active: false, revision: 0, sources: [], connections: options.connections };
  const connected = [...(options.connected ?? [])];
  const connects: [string, string][] = [];
  const investigator = new Investigator({
    store,
    runs: () => runs,
    shareStatus: status,
    share: async (ids, anchor, sessionIds) => {
      shares.push([ids, anchor, sessionIds]);
      const runs = anchor === undefined ? (sessionIds ?? ['run-1']) : [store.find(anchor)?.sessionId ?? '*'];
      shared = new Map(ids.length ? ids.map((id) => [id, new Set(runs)]) : [['api', new Set(runs)]]);
    },
    sharesRun: (sourceId, sessionId) => shared.get(sourceId)?.has(sessionId) === true,
    addRuns: (runs) => {
      added.push([...runs]);
      for (const { sourceId, sessionId } of runs)
        shared.set(sourceId, (shared.get(sourceId) ?? new Set()).add(sessionId));
    },
    openChat: async (prompt) => {
      chats.push(prompt);
      return true;
    },
    showQuery: async (query) => {
      queries.push(query);
    },
    globalState: state,
    connected: () => connected,
    ...(options.connects === undefined
      ? {}
      : {
          connect: async (agent: 'claude' | 'codex', after: string) => {
            connects.push([agent, after]);
            if (options.connects) connected.push(agent === 'claude' ? 'Claude Code' : 'Codex');
            return options.connects ?? false;
          },
        }),
  });
  const error = (id: number, sessionId = 'run-1') =>
    store.add({ id, level: 'error', message: 'Error: boom', serverId: 'api', sessionId });
  return {
    investigator,
    connects,
    commands,
    messages,
    terminals,
    chats,
    shares,
    /** The runs added to a share of selected runs, by call. */
    added,
    queries,
    /** The labels offered in each quick pick. */
    get picks() {
      return fake.prompts.picks.map((shown) => shown.items.map((item) => (item as { label: string }).label));
    },
    runs,
    store,
    error,
    clipboard: () => fake.clipboard.text,
    save: () =>
      fake.events.onDidSaveTextDocument.fire(
        partial<vscode.TextDocument>({ uri: { scheme: 'file', fsPath: '/w/src/a.ts' } }),
      ),
    answerWarning: (answer: string) => {
      warningAnswer = answer;
    },
    pick: (label: string) => {
      options.pick = label;
    },
    /** The links given to `openExternal`, as text. */
    opened: fake.opened,
    install: (id: string) => fake.installed.add(id),
    /** The description of each agent in the latest quick pick, by its label. */
    descriptions: () =>
      new Map(
        (fake.prompts.picks.at(-1)?.items ?? []).map((item) => {
          const { label, description } = item as { label: string; description?: string };
          return [label, description] as const;
        }),
      ),
  };
}

const boom = { message: 'Error: boom', eventId: 1, query: 'message:/boom/' };

test('Investigate offers the agents here, hands the error to the chosen one, and offers it first next time', async () => {
  const h = harness({ copilot: true, connected: ['Claude Code'], pick: 'Claude Code' });
  h.error(1);
  assert.equal(await h.investigator.investigate(boom), 'claude');
  assert.deepEqual(h.picks[0], ['GitHub Copilot', 'Claude Code', 'Copy prompt for another agent']);
  assert.equal(h.terminals[0].name, 'Logline · Claude Code');
  assert.match(h.terminals[0].sent[0], /^claude '.*Investigate this error.*Follow the \/logline-triage skill/);
  assert.deepEqual(h.investigator.agents(), ['claude', 'copilot', 'copy']);

  h.pick('GitHub Copilot');
  assert.equal(await h.investigator.investigate(boom), 'copilot');
  assert.match(h.chats[0], /Start with event id 1/);
  assert.ok(!h.chats[0].includes('skill'), 'Copilot gets no skill to follow');
});

test('with the Claude Code or Codex extension installed, the error opens a new session there, not a terminal', async () => {
  const h = harness({ connected: ['Claude Code', 'Codex'], pick: 'Claude Code', installed: ['anthropic.claude-code'] });
  h.error(1);
  assert.equal(await h.investigator.investigate(boom), 'claude');
  assert.equal(h.descriptions().get('Claude Code'), 'Opens a new session');
  assert.equal(h.descriptions().get('Codex'), 'Starts it in a terminal', 'without its extension');
  assert.equal(h.terminals.length, 0);
  const link = new URL(h.opened[0]);
  assert.equal(`${link.protocol}//${link.host}${link.pathname}`, 'vscode://anthropic.claude-code/open');
  // VS Code encodes the query once more; the extension reads what is inside with URLSearchParams.
  const prompt = new URLSearchParams(decodeURIComponent(link.search.slice(1))).get('prompt');
  assert.match(prompt ?? '', /^Investigate this error.*Follow the \/logline-triage skill.*Logline share id: share-1/);

  h.install('openai.chatgpt');
  assert.equal(await h.investigator.investigate(boom, 'codex'), 'codex');
  assert.match(h.opened[1], /^vscode:\/\/openai\.chatgpt\/\?prompt=/);
  assert.match(h.clipboard(), /Follow the \$logline-triage skill/, 'Codex also gets the prompt on the clipboard');
  assert.match(h.messages.at(-1) ?? '', /If its chat is empty, paste the prompt/, 'and a notice that stays says so');
  assert.equal(h.terminals.length, 0);
});

test('Claude Code or Codex with its extension installed is offered before it is connected, and connected when chosen', async () => {
  const h = harness({ installed: ['anthropic.claude-code'], connects: true, pick: 'Claude Code' });
  h.error(1);
  assert.equal(await h.investigator.investigate(boom), 'claude');
  assert.deepEqual(h.picks[0], ['Claude Code', 'Copy prompt for another agent'], 'not Codex: its extension is missing');
  assert.equal(h.descriptions().get('Claude Code'), 'Connects it to Logline, then opens a new session');
  assert.equal(h.connects.length, 1);
  assert.match(h.connects[0][1], /opens a new Claude Code session with the error/);
  assert.match(h.opened[0], /^vscode:\/\/anthropic\.claude-code\/open\?prompt=/, 'and the session opens after');

  // Connected now, it is not asked again.
  assert.equal(await h.investigator.investigate(boom, 'claude'), 'claude');
  assert.equal(h.connects.length, 1);
  assert.equal(h.opened.length, 2);
});

test('an agent not connected, whose connecting is cancelled, is handed nothing', async () => {
  const h = harness({ installed: ['openai.chatgpt'], connects: false });
  h.error(1);
  assert.equal(await h.investigator.investigate(boom, 'codex'), undefined);
  assert.equal(h.connects.length, 1);
  assert.equal(h.opened.length, 0);
  assert.equal(h.terminals.length, 0);
  assert.equal(h.investigator.fixStates().length, 0, 'no fix is watched');
});

test('without a way to connect, an installed agent that is not connected is not offered', async () => {
  const h = harness({ installed: ['anthropic.claude-code'] });
  assert.deepEqual(h.investigator.agents(), ['copy']);
});

test('without an agent connected, the prompt is copied for the agent in the editor', async () => {
  const h = harness();
  h.error(1);
  assert.equal(await h.investigator.investigate(boom), 'copy');
  assert.equal(h.picks.length, 0, 'with one choice there is nothing to ask');
  assert.match(h.clipboard(), /Logline share id: share-1/);
  assert.match(h.messages[0], /prompt was copied/);
});

test('logs are shared first when they are not, and an error no longer retained is said so', async () => {
  const h = harness({ shared: false });
  h.error(7);
  await h.investigator.investigate({ ...boom, eventId: 7 }, 'copy');
  assert.deepEqual(h.shares, [[['api'], 7, undefined]]);
  assert.equal(await h.investigator.investigate({ ...boom, eventId: 99 }, 'copy'), undefined);
  assert.match(h.messages.at(-1)!, /no longer in the retained logs/);
});

test('after the handoff, the error happening again in a new run is still failing', async () => {
  const h = harness();
  h.error(1);
  await h.investigator.investigate(boom, 'copy');
  h.investigator.check();
  assert.equal(h.messages.length, 1, 'nothing to say yet');
  h.runs.push({
    id: 'run-2',
    serverId: 'api',
    server: 'npm run dev',
    status: 'running',
    startedAt: Date.now() + 1,
    events: 1,
  });
  h.error(2, 'run-2');
  h.answerWarning('Show Error');
  h.investigator.check();
  assert.match(h.messages.at(-1)!, /Still failing\. Error: boom happened again in npm run dev\./);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.queries, ['id:2']);
  h.investigator.check();
  assert.equal(h.messages.filter((message) => message.includes('Still failing')).length, 1, 'said once');
});

test('Send Back on a fix still failing hands the error back to the agent it went to', async () => {
  const h = harness({ connected: ['Claude Code'], installed: ['anthropic.claude-code'] });
  h.error(1);
  await h.investigator.investigate(boom, 'claude');
  h.runs.push({
    id: 'run-2',
    serverId: 'api',
    server: 'npm test',
    status: 'running',
    startedAt: Date.now() + 1,
    events: 1,
  });
  h.error(2, 'run-2');
  h.answerWarning('Send Back');
  h.investigator.check();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.opened.length, 2, 'a second Claude Code session, with no agent to choose');
  assert.equal(h.picks.length, 0);
  assert.match(decodeURIComponent(h.opened[1]).replace(/\+/g, ' '), /Start with event id 2/);
});

test('a run that keeps going is fixed once it logs enough after a save without the error', async () => {
  const h = harness();
  h.error(1);
  h.runs.push({ id: 'run-1', serverId: 'api', server: 'npm run dev', status: 'running', startedAt: 0, events: 1 });
  await h.investigator.investigate(boom, 'copy');
  h.save();
  for (let id = 2; id < 60; id++)
    h.store.add({ id, level: 'info', message: 'ok', serverId: 'api', sessionId: 'run-1' });
  h.investigator.check();
  assert.match(
    h.messages.at(-1)!,
    /Fixed locally\. Error: boom did not happen in 58 events from npm run dev since the change\. No other errors/,
  );
});

test('the command without an error lists the error groups to choose from', async () => {
  const h = harness();
  assert.equal(await h.commands.get('logline.investigate')!(), undefined);
  assert.match(h.messages[0], /No errors/);
  h.error(1);
  h.error(2);
  assert.equal(await h.commands.get('logline.investigate')!(), 'copy');
  assert.match(h.clipboard(), /`Error: boom` \(2 times\)/);
});

test('an error from a source not shared yet is added to what is shared, so the agent can read it', async () => {
  const h = harness({ sharedSource: 'web' });
  h.error(3, 'run-1');
  await h.investigator.investigate({ ...boom, eventId: 3 }, 'copy');
  assert.deepEqual(h.shares, [], 'the share stays the one agents read');
  assert.deepEqual(h.added, [[{ sourceId: 'api', sessionId: 'run-1' }]]);
  assert.match(h.clipboard(), /Start with event id 3/);
});

test('captured events are checked once for a burst, not on every notification', async () => {
  const h = harness();
  h.error(1);
  h.investigator.schedule(0);
  await h.investigator.investigate(boom, 'copy');
  h.runs.push({
    id: 'run-2',
    serverId: 'api',
    server: 'npm run dev',
    status: 'running',
    startedAt: Date.now() + 1,
    events: 1,
  });
  h.error(2, 'run-2');
  h.investigator.schedule(0);
  h.investigator.schedule(0);
  assert.ok(!h.messages.some((message) => message.includes('Still failing')), 'not yet');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.messages.filter((message) => message.includes('Still failing')).length, 1);
  h.investigator.dispose();
});

test('an Ask agent workflow shares everything when nothing is shared, then hands the agent its prompt', async () => {
  const h = harness({ copilot: true, shared: false, pick: 'GitHub Copilot' });
  assert.equal(await h.investigator.ask('triage', 'level:error'), 'copilot');
  assert.deepEqual(h.shares, [[[], undefined, undefined]], 'shared with the usual confirmation, as the panel says');
  assert.match(h.chats[0], /^With the Logline tools: Find the most important errors/);
  assert.match(h.chats[0], /logline-triage skill or the Logline MCP prompt triage/);
  assert.match(h.chats[0], /search is `level:error`/);
  assert.equal(h.investigator.fixStates().length, 0, 'a workflow is not a fix to watch');

  h.pick('Copy prompt for another agent');
  await h.investigator.ask('verify');
  assert.equal(h.shares.length, 1, 'already shared');
  assert.match(h.clipboard(), /my last code change works at runtime/);
  assert.match(h.messages.at(-1)!, /The prompt was copied/);
});

test('reproducing a production error needs a connection with a log table first', async () => {
  const h = harness({ copilot: true });
  assert.equal(await h.investigator.ask('reproduce-prod'), undefined);
  assert.match(h.messages[0], /Connect a log service, or a database with a log table, first: Add logs → Remote/);
  assert.doesNotMatch(h.messages[0], /Connections agents may fetch from/, 'Sharing lists none to allow yet');
  assert.equal(h.chats.length, 0);
});

test('reproducing a production error needs a connection agents may fetch from', async () => {
  const connections = [{ id: 'staging', label: 'Datadog · staging', type: 'datadog', agents: false }];
  const h = harness({ copilot: true, connections });
  assert.equal(await h.investigator.ask('reproduce-prod'), undefined);
  assert.match(
    h.messages[0],
    /Allow agents to fetch from a connection first: AI tab → Sharing → Connections agents may fetch from/,
  );
  assert.equal(h.chats.length, 0);
});

test('reproducing a production error names the connections agents may fetch from', async () => {
  const connections = [
    { id: 'prod', label: 'Datadog · prod', type: 'datadog', agents: true },
    { id: 'staging', label: 'Datadog · staging', type: 'datadog', agents: false },
  ];
  const h = harness({ copilot: true, pick: 'GitHub Copilot', connections });
  assert.equal(await h.investigator.ask('reproduce-prod'), 'copilot');
  assert.match(h.chats[0], /Connections agents may fetch from: .*Datadog · prod/);
  assert.doesNotMatch(h.chats[0], /staging/);
});

test('picked rows share their runs and go to the agent with their event ids', async () => {
  const h = harness({ copilot: true, shared: false, pick: 'GitHub Copilot' });
  h.error(1);
  h.store.add({ id: 2, level: 'info', message: 'GET /orders', serverId: 'api', sessionId: 'run-2' });
  assert.equal(await h.investigator.sendEvents([1, 2, 99]), 'copilot');
  assert.deepEqual(h.shares, [[['api'], undefined, ['run-1', 'run-2']]]);
  assert.match(h.chats[0], /^Look at these 2 log events with the Logline tools: event ids 1, 2 \(`Error: boom`\)\./);
  assert.equal(await h.investigator.sendEvents([99]), undefined, 'rows no longer retained');
  assert.match(h.messages.at(-1)!, /no longer in the retained logs/);
});

test('picked rows from a run not shared yet, of a source that is, add that run to the share', async () => {
  const h = harness({ copilot: true, pick: 'GitHub Copilot' });
  h.error(1, 'run-2');
  h.store.add({ id: 2, level: 'info', message: 'plain', serverId: 'api' });
  assert.equal(await h.investigator.sendEvents([1, 2]), 'copilot');
  assert.deepEqual(h.shares, []);
  assert.deepEqual(h.added, [
    [
      { sourceId: 'api', sessionId: 'run-2' },
      { sourceId: 'api', sessionId: '*' },
    ],
  ]);
  await h.investigator.sendEvents([1, 2]);
  assert.equal(h.added.length, 1, 'shared already, so nothing is added');
});
