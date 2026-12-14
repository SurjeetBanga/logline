import { ageText, lastActive, modelText, sessionTotal, shortCount } from '../../core/agents/agent-panel';
import { fixLine, fixPhase } from '../../core/agents/fix-text';
import type { OverviewAgentSession, OverviewFix } from '../../protocol/overview';
import type { Snapshot } from '../../protocol/messages';
import { cell, create } from '../dom';

// What the AI tab's Fixes, Sharing, and Agent sessions show, built from the snapshot and the sessions the host
// sends. Each button names its action in `data-action`, which the tab handles in one place.

/** The AI tab's sections, in the order of its rail. */
export const AI_SECTIONS = ['fixes', 'sharing', 'sessions', 'calls'] as const;
export type AiSection = (typeof AI_SECTIONS)[number];

export type AiData = Pick<Snapshot, 'agentSharing' | 'agentSetup' | 'agentClients' | 'agentAsk' | 'connections'>;

/** The section a tab opened afresh shows: a fix, else what is shared, else the LLM calls, else how to start a fix. */
export function defaultSection(data: AiData | undefined, calls: number): AiSection {
  if (data?.agentAsk?.fixes?.length) return 'fixes';
  if (data?.agentSharing?.active) return 'sharing';
  return calls ? 'calls' : 'fixes';
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A button that names its action, and the fix or agent it acts on, for the tab's one click handler. */
export function action(name: string, text: string, title: string, value = '', primary = false): HTMLButtonElement {
  const button = create('button', primary ? 'share-toggle primary' : 'share-toggle', text);
  button.dataset.action = name;
  button.dataset.key = `${name}:${value}`;
  if (value) button.dataset.value = value;
  button.title = title;
  return button;
}

/**
 * A card with a title, a line under it, and its actions: what a section says when it has nothing to list, and what
 * Sharing shares. A pill before the title gives its state, coloured by `phase`.
 */
export function infoCard(
  title: string,
  meta: string,
  buttons: HTMLElement[] = [],
  pill?: { text: string; phase: string },
): HTMLElement {
  const card = create('div', 'ai-card ai-info-card');
  if (pill) {
    card.dataset.phase = pill.phase;
    card.append(create('span', 'ai-pill', pill.text));
  }
  const text = create('div', 'ai-card-text');
  text.append(create('div', 'ai-card-heading', title), create('div', 'ai-card-meta', meta));
  card.append(text);
  if (buttons.length) {
    const actions = create('span', 'ai-actions');
    actions.append(...buttons);
    card.append(actions);
  }
  return card;
}

/** When a fix started, or when it settled, with what it is doing or what the run after it showed. */
export function fixMeta(fix: OverviewFix): string {
  const settled = fix.phase === 'fixed' || fix.phase === 'failing';
  const when = settled && fix.settledAt !== undefined ? `${fixPhase(fix)} at ${clock(fix.settledAt)}` : '';
  return [fix.source, fix.agent, `started ${clock(fix.at)}`, when, fixLine(fix)].filter(Boolean).join(' · ');
}

/** Each error handed to an agent, newest first: where it stands, and Show error, Send back, Review, and Dismiss. */
export function fixCards(fixes: OverviewFix[]): HTMLElement[] {
  if (!fixes.length)
    return [
      infoCard(
        'No fixes yet',
        'Choose Fix on an error row, or Ask agent → Fix errors in view, and Logline follows each fix here: the files the agent changes, the run it starts again, and whether the error is gone.',
      ),
    ];
  return fixes.map((fix) => {
    const card = create('div', 'ai-card');
    card.dataset.phase = fix.phase;
    const text = create('div', 'ai-card-text');
    const message = create('div', 'ai-card-title', fix.message);
    message.title = [fix.message, fix.location].filter(Boolean).join('\n');
    text.append(message, create('div', 'ai-card-meta', fixMeta(fix)));
    const actions = create('span', 'ai-actions');
    actions.append(
      action('show', 'Show error', 'Show the error in the logs', fix.id),
      ...(fix.phase === 'failing'
        ? [action('again', 'Send back', `Hand the error back to ${fix.agent} as it happened again`, fix.id, true)]
        : []),
      ...(fix.phase === 'fixed' ? [action('changes', 'Review', 'Review the changes in Source Control', fix.id)] : []),
      action('dismiss', 'Dismiss', 'Stop following this fix', fix.id),
    );
    card.append(create('span', 'ai-pill', fixPhase(fix)), text, actions);
    return card;
  });
}

const plural = (count: number, word: string) => `${count.toLocaleString()} ${count === 1 ? word : `${word}s`}`;

/** What is shared and since when, each source with its runs and events, or that nothing is. */
export function sharingSummary(data: AiData): HTMLElement[] {
  const sharing = data.agentSharing;
  if (!sharing?.active)
    return [
      infoCard(
        'Nothing is shared',
        'Share your logs, or hand an agent a task with Ask agent, and the agents below can read them, redacted and read-only.',
        [action('share', 'Start sharing', 'Share everything captured in this window with agents', '', true)],
        { text: 'Off', phase: 'off' },
      ),
    ];
  const runs = sharing.sources.reduce((sum, source) => sum + (source.runs?.length ?? source.sessions), 0);
  const events = sharing.sources.reduce((sum, source) => sum + source.events, 0);
  const since = data.agentAsk?.sharedAt;
  const what =
    sharing.scope === 'selected'
      ? `${plural(runs, 'run')} picked; later commands stay private`
      : 'Everything captured in this window, and what comes next';
  const meta = [since !== undefined ? `Since ${clock(since)}` : '', plural(runs, 'run'), plural(events, 'event')];
  const card = infoCard(
    what,
    meta.filter(Boolean).join(' · '),
    [
      action('scope', 'Change scope', 'Choose what agents can read, in Ask agent'),
      action('stop', 'Stop sharing', 'Stop sharing logs with agents'),
    ],
    { text: 'Sharing', phase: 'sharing' },
  );
  if (sharing.sources.length) {
    const list = create('div', 'ai-share-sources');
    for (const source of sharing.sources) {
      const count = source.runs?.length ?? source.sessions;
      const row = create('div', 'ai-share-source');
      row.append(
        create('span', 'ai-share-source-name', source.label),
        create('span', 'ai-share-count', plural(count, 'run')),
        create('span', 'ai-share-count', plural(source.events, 'event')),
      );
      list.append(row);
    }
    card.append(list);
  }
  return [card];
}

/**
 * Connections agents may fetch from: each connection with a log table, with Allow for agents to fetch from it, or nothing while
 * there is none. Agents fetch with a search, so a database without a mapped log table cannot be offered.
 */
export function connectionRows(connections: NonNullable<AiData['connections']>): HTMLElement[] {
  const mapped = connections.filter((connection) => connection.mapped);
  if (!mapped.length) return [];
  const list = create('div', 'share-agent-list ai-list');
  for (const connection of mapped) {
    const row = create('div', 'share-connection');
    const allow = action(
      'allow',
      connection.agents ? 'Allowed' : 'Allow',
      connection.agents
        ? `Agents may fetch logs from ${connection.label}. Click to stop them.`
        : `Let agents you share with fetch logs from ${connection.label}`,
      connection.id,
    );
    allow.classList.add('share-allow');
    allow.ariaPressed = String(connection.agents);
    row.append(create('span', 'share-agent-name', connection.label), allow);
    list.append(row);
  }
  return [
    create('h4', 'ai-heading', 'Connections agents may fetch from'),
    list,
    create(
      'p',
      'share-note',
      'Agents you share with may fetch logs from the ones you allow, up to 24 hours at a time, at most 10 times a minute.',
    ),
  ];
}

/** When an agent last read what is shared, as a line under its name. */
export function readLine(agent: string, data: AiData, now: number): string | undefined {
  const read = data.agentAsk?.readers?.find((reader) => reader.agent === agent);
  if (!read) return undefined;
  const age = ageText(read.at, now);
  return age === 'now' ? 'Read shared logs just now' : `Last read ${age} ago`;
}

/** The agent sessions as a table: each session's agent, tokens, tool calls, and failed calls; or why there are none. */
export function sessionTable(
  sessions: { enabled: boolean; sessions: OverviewAgentSession[] } | undefined,
  now: number,
): HTMLElement[] {
  if (!sessions) return [create('p', 'ai-empty', 'Loading…')];
  if (!sessions.enabled)
    return [
      infoCard(
        'Agent sessions are off',
        'Logline can read the Claude Code, Codex, and Copilot sessions in this workspace, with their tokens, tool calls, and failed calls. Transcripts are read on this machine only.',
        [action('sessionsOn', 'Show agent sessions…', 'Read agent sessions in this workspace', '', true)],
      ),
    ];
  if (!sessions.sessions.length)
    return [
      infoCard(
        'No agent sessions yet',
        'Claude Code, Codex, and Copilot sessions in this workspace show here once one starts, with their tokens, tool calls, and failed calls.',
      ),
    ];
  const table = create('table', 'trace-table ai-sessions-table');
  table.ariaLabel = 'Agent sessions';
  const head = create('tr');
  for (const name of ['Session', 'Agent', 'Tokens', 'Tools', 'Failed', 'Active']) head.append(create('th', '', name));
  const thead = create('thead');
  thead.append(head);
  const body = create('tbody');
  for (const session of sessions.sessions) {
    const row = create('tr', 'ai-call-row');
    row.tabIndex = 0;
    row.dataset.action = 'session';
    row.dataset.value = session.id;
    row.dataset.key = `session:${session.id}`;
    row.title = `${session.title}\n${[session.agent, modelText(session.model)].join(' · ')}\n${shortCount(session.tokens.input)} in · ${shortCount(session.tokens.output)} out · ${shortCount(session.tokens.cached)} cached\nShow its run in Logs.`;
    row.append(
      cell(session.title, 'trace-name'),
      cell(session.agent, 'ai-agent'),
      cell(shortCount(sessionTotal(session)), 'ai-tokens'),
      cell(session.toolCalls.toLocaleString(), 'ai-tokens'),
      cell(
        session.failedCalls ? session.failedCalls.toLocaleString() : '',
        session.failedCalls ? 'ai-tokens ai-failed' : 'ai-tokens',
      ),
      cell(session.lastAt === undefined ? '' : lastActive(session.lastAt, now), 'ai-finish'),
    );
    body.append(row);
  }
  table.append(thead, body);
  return [table];
}
