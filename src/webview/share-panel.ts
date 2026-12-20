import type { AskWorkflow } from '../core/agent-asks';
import { isHostClient } from '../core/agents/agent-connection';
import type { AskAgent } from '../protocol/agent-messages';
import type { AgentSetupView, Snapshot } from '../protocol/messages';
import type { Elements } from './dom';
import type { EventScope } from './event-scope';
import type { WebviewApi } from './types';
import { create, setLabel } from './dom';
import { createFixBanner } from './fix-banner';

type ShareElements = Pick<
  Elements,
  | 'shareAgent'
  | 'shareMenuButton'
  | 'sharePanel'
  | 'shareState'
  | 'shareScopeAll'
  | 'shareScopeRuns'
  | 'shareRunsHint'
  | 'shareSpecificRuns'
  | 'shareToggle'
  | 'statusAction'
  | 'shareSettings'
  | 'shareAsk'
  | 'shareNext'
  | 'shareNextText'
  | 'shareNextStep'
  | 'fixBanner'
>;

// The workflows Ask agent offers: what each does, by its MCP prompt name.
const WORKFLOWS: [AskWorkflow, string, string][] = [
  ['triage', 'Fix errors in view', 'Group the errors in view and find the likeliest cause'],
  ['verify', 'Verify my last change', 'Check the logs your latest edit produced'],
  ['slow-request', 'Why is this slow?', 'Trace slow requests back to their cause'],
  ['reproduce-prod', 'Reproduce production error', 'Fetch it from a connection, reproduce it here, and fix it'],
];

/** What each workflow's tooltip adds while nothing is shared. */
const SHARES_FIRST = 'Shares what is chosen under Sharing first.';

type ShareData = Pick<Snapshot, 'agentSharing' | 'agentClients' | 'connections' | 'agentAsk' | 'agentSetup'>;

/** What the Ask agent button says: Ask agent while nothing is shared; while sharing, which agent reads it. */
export function askLabel(data: ShareData): { text: string; state: 'off' | 'on' | 'read' } {
  if (!data.agentSharing?.active) return { text: 'Ask agent', state: 'off' };
  const reader = data.agentClients?.[0];
  if (reader) return { text: `Shared · ${reader} reading`, state: 'read' };
  return { text: 'Shared', state: 'on' };
}

/** The step an agent is missing, as a button on its row. */
export type AgentStep =
  | { action: 'ask'; agent: AskAgent; label: string; title: string }
  | { action: 'reload'; label: string; title: string }
  | { action: 'connect'; agent: 'claude' | 'codex' | 'host'; label: string; title: string };

export interface AgentRow {
  name: string;
  detail: string;
  state?: { text: string; tone: 'ready' | 'muted' };
  connect?: 'claude' | 'codex' | 'host';
  /** What it misses before it reads what is shared, once it is set up. */
  step?: AgentStep;
  /** Set up to read, Copilot included, but has not read what is shared. */
  waiting?: boolean;
}

const READING = { text: 'Reading', tone: 'ready' } as const;
const RECENTLY = 'Read shared logs in the last few minutes';

/** Hand the errors in view to an agent by name: a new session, for Claude Code and Codex, loads Logline. */
function askStep(agent: AskAgent, name: string): AgentStep {
  return agent === 'copy'
    ? { action: 'ask', agent, label: 'Copy Prompt', title: `Copy a prompt to paste into ${name}'s chat` }
    : {
        action: 'ask',
        agent,
        label: `Ask ${name}`,
        title:
          agent === 'copilot'
            ? 'Open Copilot in agent mode on the errors in view'
            : `Open a new ${name} session on the errors in view; a new session loads Logline`,
      };
}

/**
 * Each agent, with whether it can read what is shared, and while it does not, the step it misses: set up, its MCP
 * server registered, started by the agent since, and asked to read.
 */
export function agentRows(setup: AgentSetupView | undefined, readers: string[] = [], sharing = false): AgentRow[] {
  const copilotReads = readers.includes('GitHub Copilot');
  const rows: AgentRow[] = [
    setup?.copilot === false
      ? {
          name: 'GitHub Copilot',
          detail: 'Install GitHub Copilot Chat to use it',
          state: { text: 'Not installed', tone: 'muted' },
        }
      : copilotReads
        ? { name: 'GitHub Copilot', detail: RECENTLY, state: READING }
        : {
            name: 'GitHub Copilot',
            detail: sharing
              ? 'Reads shared logs when you ask it in agent mode'
              : 'Built in · reads shared logs from agent chat',
            state: { text: 'Ready', tone: 'ready' },
            ...(sharing ? { step: askStep('copilot', 'Copilot'), waiting: true } : {}),
          },
  ];
  const host = setup?.host;
  if (host) {
    const stage = setup.stages?.[host];
    if (readers.some((reader) => isHostClient(reader, host)))
      rows.push({ name: host, detail: RECENTLY, state: READING });
    else if (stage === 'not_started')
      rows.push({
        name: host,
        detail: `Added · ${host} has not started Logline: turn it on in its MCP settings, or reload the window`,
        state: { text: 'Not started', tone: 'muted' },
        step: { action: 'reload', label: 'Reload Window', title: `Reload, which starts ${host}'s MCP servers again` },
        waiting: sharing,
      });
    else if (stage === 'connected')
      rows.push({
        name: host,
        detail: sharing ? "Connected · hasn't read yet" : 'Set up · reads what you share',
        state: { text: 'Connected', tone: 'ready' },
        ...(sharing ? { step: askStep('copy', host), waiting: true } : {}),
      });
    else rows.push({ name: host, detail: `Not set up in ${host} yet`, connect: 'host' });
  }
  for (const [name, agent] of [
    ['Claude Code', 'claude'],
    ['Codex', 'codex'],
  ] as const) {
    const stage = setup?.stages?.[name];
    if (setup && !setup.external)
      rows.push({
        name,
        detail: 'Turn on logline.externalAgents to connect it',
        state: { text: 'Off', tone: 'muted' },
      });
    else if (readers.includes(name)) rows.push({ name, detail: RECENTLY, state: READING });
    else if (stage === 'not_registered')
      rows.push({
        name,
        detail: 'Its skills are added, but its MCP server is not registered: the setup command did not finish',
        state: { text: 'Not registered', tone: 'muted' },
        step: { action: 'connect', agent, label: 'Set Up Again', title: `Register Logline's MCP server with ${name}` },
        waiting: sharing,
      });
    else if (stage === 'not_started')
      rows.push({
        name,
        detail: 'Set up · a new session loads Logline; one open before setup does not',
        state: { text: 'Set up', tone: 'ready' },
        ...(sharing ? { step: askStep(agent, name), waiting: true } : {}),
      });
    else if (stage === 'connected' || setup?.connected.includes(name))
      rows.push({
        name,
        detail: sharing && stage === 'connected' ? "Connected · hasn't read yet" : 'Set up · reads what you share',
        state: { text: 'Connected', tone: 'ready' },
        ...(sharing ? { step: askStep(agent, name), waiting: true } : {}),
      });
    else rows.push({ name, detail: 'Not set up in this editor yet', connect: agent });
  }
  return rows;
}

/**
 * While sharing and no agent reads: the step to take first, from the agent set up most deliberately, the editor's
 * own, then Claude Code and Codex, then Copilot; with none set up, connecting one.
 */
export function nextStep(rows: AgentRow[]): { agent: string; detail: string; step: AgentStep } | undefined {
  if (rows.some((row) => row.state === READING)) return undefined;
  const waiting = rows.filter((row) => row.waiting && row.step);
  const first = waiting.find((row) => row.name !== 'GitHub Copilot') ?? waiting[0];
  if (first) return { agent: first.name, detail: first.detail, step: first.step! };
  const connect = rows.find((row) => row.connect);
  return connect
    ? {
        agent: connect.name,
        detail: 'No agent is set up to read what you share',
        step: {
          action: 'connect',
          agent: connect.connect!,
          label: `Connect ${connect.name}`,
          title: `Register Logline's MCP server and skills with ${connect.name}`,
        },
      }
    : undefined;
}

/** Take an agent's missing step: ask it about the errors in view, reload the window, or set it up. */
export function postStep(api: WebviewApi, step: AgentStep, query = ''): void {
  if (step.action === 'ask')
    api.postMessage({ type: 'askAgent', workflow: 'triage', agent: step.agent, ...(query ? { query } : {}) });
  else if (step.action === 'reload') api.postMessage({ type: 'reloadWindow' });
  else api.postMessage({ type: 'connectAgent', agent: step.agent });
}

/** Each agent as a row: its name with a line under it, its state, and Connect… or its missing step. */
export function agentElements(
  rows: AgentRow[],
  scope: EventScope,
  connect: (agent: 'claude' | 'codex' | 'host') => void,
  connectText: (name: string) => string = () => 'Connect…',
  step: (step: AgentStep) => void = (missing) => missing.action === 'connect' && connect(missing.agent),
): HTMLElement[] {
  return rows.map((row) => {
    const item = create('div', 'share-agent');
    const text = create('span', 'share-agent-text');
    text.append(create('span', 'share-agent-name', row.name), create('span', 'share-hint', row.detail));
    item.append(text);
    if (row.state) item.append(create('span', `share-agent-state ${row.state.tone}`, row.state.text));
    if (row.connect) {
      const agent = row.connect;
      const button = create('button', 'share-connect', connectText(row.name));
      button.title = `Register Logline's MCP server and skills with ${row.name}`;
      scope.click(button, () => connect(agent));
      item.append(button);
    } else if (row.step) {
      const missing = row.step;
      const button = create('button', 'share-connect', missing.label);
      button.title = missing.title;
      scope.click(button, () => step(missing));
      item.append(button);
    }
    return item;
  });
}

/**
 * Ask agent as a split button: either part opens a panel of workflows to hand an agent, then what agents can read
 * with Start and Stop sharing. Which agents are set up, and which connections they may fetch from, are in the AI
 * tab's Sharing, which the panel links to. While sharing, the button says whether an agent reads what is shared.
 */
export function createSharePanel(
  elements: ShareElements,
  api: WebviewApi,
  scope: EventScope,
  createPopover: (
    container: HTMLElement,
    button: HTMLElement,
    panel: HTMLElement,
  ) => { open(): void; close(restore?: boolean): void },
  /** Opens the AI tab on Sharing, with the agents and the connections they may fetch from. */
  openSharing: () => void = () => {},
  /** The search the panel applies, which a workflow hands the agent; not what is typed but not yet entered. */
  appliedQuery: () => string = () => '',
) {
  // Shorter than `api.postMessage` at each of this module's many requests, once minified.
  const post: WebviewApi['postMessage'] = (request) => api.postMessage(request);
  let sharing = false;
  let scopeAll = true;
  const fixBanner = createFixBanner(elements.fixBanner, api, scope);
  const popover = createPopover(
    elements.shareMenuButton.closest<HTMLElement>('.popover-container')!,
    elements.shareMenuButton,
    elements.sharePanel,
  );

  // Start sharing shares what the panel's scope says; the button opens the panel.
  scope.click(elements.shareToggle, () => {
    if (sharing) post({ type: 'stopSharing' });
    else if (scopeAll) post({ type: 'shareWithAgent' });
    else post({ type: 'shareWithAgent', chooseRuns: true });
  });
  scope.click(elements.shareAgent, (event) => {
    event.stopPropagation();
    if (elements.sharePanel.hidden) popover.open();
    else popover.close();
  });

  /** Hand a workflow to an agent; with nothing shared, the panel's scope is shared first. */
  function ask(workflow: AskWorkflow, copy?: boolean): void {
    popover.close();
    post({
      type: 'askAgent',
      workflow,
      ...(appliedQuery() ? { query: appliedQuery() } : {}),
      ...(!sharing && !scopeAll ? { chooseRuns: true } : {}),
      ...(copy ? { copy } : {}),
    });
  }

  /**
   * The workflows, one line each with what it does as its tooltip; Reproduce production error only once agents may
   * fetch from a connection.
   */
  function askSection(data: ShareData): HTMLElement[] {
    const allowed = (data.connections ?? []).some((connection) => connection.agents && connection.mapped);
    return WORKFLOWS.filter(([workflow]) => allowed || workflow !== 'reproduce-prod').map(([workflow, title, hint]) => {
      const item = create('button', 'share-workflow', title);
      item.title = sharing ? hint : `${hint}. ${SHARES_FIRST}`;
      scope.click(item, () => ask(workflow));
      return item;
    });
  }

  function render(data: ShareData): void {
    const { text, state } = askLabel(data);
    setLabel(elements.shareAgent, text);
    elements.shareAgent.dataset.share = state;
    elements.shareAgent.title =
      state === 'off'
        ? 'Ask an agent to fix errors, verify a change, or explain slow requests'
        : `${text}. Click for workflows and Stop sharing.`;
    const next = JSON.stringify([sharing, data.connections?.map((item) => item.agents && item.mapped)]);
    if (next !== elements.shareAsk.dataset.signature) {
      elements.shareAsk.dataset.signature = next;
      elements.shareAsk.replaceChildren(...askSection(data));
    }
  }
  // Everything takes effect at once while sharing; otherwise it is what Start sharing shares.
  scope.listen(elements.shareScopeAll, 'change', () => {
    scopeAll = true;
    elements.shareSpecificRuns.hidden = true;
    if (sharing) post({ type: 'shareWithAgent' });
  });
  scope.listen(elements.shareScopeRuns, 'change', () => {
    scopeAll = false;
    elements.shareSpecificRuns.hidden = false;
    if (sharing) post({ type: 'shareWithAgent', chooseRuns: true });
  });
  scope.click(elements.shareSpecificRuns, () => post({ type: 'shareWithAgent', chooseRuns: true }));
  scope.click(elements.statusAction, () => {
    popover.close();
    post({ type: 'showStatus' });
  });
  // While sharing and no agent reads, the step the likeliest agent misses.
  let missing: AgentStep | undefined;
  scope.click(elements.shareNextStep, () => {
    if (!missing) return;
    popover.close();
    postStep(api, missing, appliedQuery());
  });
  scope.click(elements.shareSettings, () => {
    popover.close();
    openSharing();
  });

  return {
    open: () => popover.open(),
    update(data: ShareData): void {
      const status = data.agentSharing;
      sharing = Boolean(status?.active);
      render(data);
      fixBanner(data.agentAsk?.fixes?.[0]);
      const runs = sharing
        ? status.sources.reduce((sum, source) => sum + (source.runs?.length ?? source.sessions), 0)
        : 0;
      if (sharing) scopeAll = status.scope !== 'selected';
      elements.shareState.textContent = sharing ? 'On' : 'Off';
      elements.shareState.classList[sharing ? 'add' : 'remove']('on');
      elements.shareScopeAll.checked = scopeAll;
      elements.shareScopeRuns.checked = !scopeAll;
      elements.shareSpecificRuns.hidden = scopeAll;
      // Before sharing, Specific runs says what it leaves out; a share of chosen runs also says how many.
      elements.shareRunsHint.hidden = sharing && scopeAll;
      elements.shareRunsHint.textContent = sharing
        ? `${runs} run${runs === 1 ? '' : 's'} shared; later commands stay private`
        : 'Choose runs; later commands stay private';
      elements.shareToggle.textContent = sharing ? 'Stop sharing' : 'Start sharing';
      elements.shareToggle.classList[sharing ? 'remove' : 'add']('primary');
      elements.shareMenuButton.classList[sharing ? 'add' : 'remove']('sharing');
      const next = sharing ? nextStep(agentRows(data.agentSetup, data.agentClients, true)) : undefined;
      missing = next?.step;
      elements.shareNext.hidden = !next;
      if (next) {
        elements.shareNextText.textContent = `No agent has read yet. ${next.agent}: ${next.detail}.`;
        elements.shareNextStep.textContent = next.step.label;
        elements.shareNextStep.title = next.step.title;
      }
    },
  };
}
