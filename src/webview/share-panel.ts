import type { AskWorkflow } from '../core/agent-asks';
import type { AgentSetupView, ConnectionView, Snapshot } from '../protocol/messages';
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
  | 'shareAgentList'
  | 'shareProduction'
  | 'shareConnectionList'
  | 'shareToggle'
  | 'statusAction'
  | 'shareAsk'
  | 'fixBanner'
  | 'search'
>;

/** A share no agent has read for this long turns the button amber, with a way to get an agent reading. */
export const UNREAD_MS = 3 * 60_000;

// The workflows Ask agent offers: what each does, by its MCP prompt name.
const WORKFLOWS: [AskWorkflow, string, string][] = [
  ['triage', 'Fix errors in view', 'Group the errors in view and find the likeliest cause'],
  ['verify', 'Verify my last change', 'Check the logs your latest edit produced'],
  ['slow-request', 'Why is this slow?', 'Trace slow requests back to their cause'],
  ['reproduce-prod', 'Reproduce production error', 'Fetch it from a connection, reproduce it here, and fix it'],
];

type ShareData = Pick<Snapshot, 'agentSharing' | 'agentSetup' | 'agentClients' | 'connections' | 'agentAsk'>;

/**
 * What the Ask agent button says: Ask agent while nothing is shared; while sharing, which agent reads it, or, once a
 * share has gone unread for a few minutes, that no agent has read it yet.
 */
export function askLabel(data: ShareData, now: number): { text: string; state: 'off' | 'on' | 'read' | 'unread' } {
  if (!data.agentSharing?.active) return { text: 'Ask agent', state: 'off' };
  const reader = data.agentClients?.[0];
  if (reader) return { text: `Shared · ${reader} reading`, state: 'read' };
  const since = data.agentAsk?.sharedAt;
  if (since !== undefined && !data.agentAsk?.read && now - since >= UNREAD_MS)
    return { text: 'Shared · no agent has read yet', state: 'unread' };
  return { text: 'Shared', state: 'on' };
}

export interface AgentRow {
  name: string;
  detail: string;
  state?: { text: string; tone: 'ready' | 'muted' };
  connect?: 'claude' | 'codex';
}

/** Each agent, with whether it can read what is shared and how to set it up when it cannot. */
export function agentRows(setup: AgentSetupView | undefined, readers: string[] = []): AgentRow[] {
  const rows: AgentRow[] = [
    setup?.copilot === false
      ? {
          name: 'GitHub Copilot',
          detail: 'Install GitHub Copilot Chat to use it',
          state: { text: 'Not installed', tone: 'muted' },
        }
      : {
          name: 'GitHub Copilot',
          detail: readers.includes('GitHub Copilot')
            ? 'Read shared logs in the last few minutes'
            : 'Built in · reads shared logs from agent chat',
          state: { text: readers.includes('GitHub Copilot') ? 'Reading' : 'Ready', tone: 'ready' },
        },
  ];
  for (const [name, agent] of [
    ['Claude Code', 'claude'],
    ['Codex', 'codex'],
  ] as const) {
    if (setup && !setup.external)
      rows.push({
        name,
        detail: 'Turn on logline.externalAgents to connect it',
        state: { text: 'Off', tone: 'muted' },
      });
    else if (readers.includes(name))
      rows.push({
        name,
        detail: 'Read shared logs in the last few minutes',
        state: { text: 'Reading', tone: 'ready' },
      });
    else if (setup?.connected.includes(name))
      rows.push({ name, detail: 'Set up · reads what you share', state: { text: 'Connected', tone: 'ready' } });
    else rows.push({ name, detail: 'Not set up in this editor yet', connect: agent });
  }
  return rows;
}

/**
 * Each agent as a row: its name with a line under it, its state, and Connect… while it is not set up, for the
 * Ask agent panel and the AI tab's Sharing.
 */
export function agentElements(
  rows: AgentRow[],
  scope: EventScope,
  connect: (agent: 'claude' | 'codex') => void,
  connectText: (name: string) => string = () => 'Connect…',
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
    }
    return item;
  });
}

/**
 * Ask agent as a split button: either part opens a panel of workflows to hand an agent, what agents can read with
 * Start and Stop sharing, which agents are set up, and which connections they may fetch from. While sharing, the
 * button says whether an agent reads what is shared.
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
) {
  // Shorter than `api.postMessage` at each of this module's many requests, once minified.
  const post: WebviewApi['postMessage'] = (request) => api.postMessage(request);
  let sharing = false;
  let scopeAll = true;
  let signature = '';
  let last: ShareData | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  scope.track(() => clearTimeout(timer));
  const fixBanner = createFixBanner(elements.fixBanner, api, scope);
  const popover = createPopover(
    elements.shareMenuButton.closest<HTMLElement>('.popover-container')!,
    elements.shareMenuButton,
    elements.sharePanel,
  );

  function connectionList(connections: ConnectionView[]): HTMLElement[] {
    return connections.map((connection) => {
      const item = create('div', 'share-connection');
      const name = create('span', 'share-agent-name', connection.label);
      const toggle = create('button', 'share-allow');
      toggle.ariaPressed = String(connection.agents);
      toggle.textContent = connection.agents ? 'Allowed' : 'Allow';
      toggle.title = connection.agents
        ? `Agents may fetch logs from ${connection.label}. Click to stop them.`
        : `Let agents you share with fetch logs from ${connection.label}`;
      scope.click(toggle, () =>
        post({ type: 'connectionAgents', connectionId: connection.id, enabled: !connection.agents }),
      );
      item.append(name, toggle);
      return item;
    });
  }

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
      ...(elements.search.value.trim() ? { query: elements.search.value.trim() } : {}),
      ...(!sharing && !scopeAll ? { chooseRuns: true } : {}),
      ...(copy ? { copy } : {}),
    });
  }

  /** The workflows, and above them, while a share goes unread, a way to get an agent reading it. */
  function askSection(data: ShareData, unread: boolean): HTMLElement[] {
    const allowed = (data.connections ?? []).some((connection) => connection.agents && connection.mapped);
    const items = WORKFLOWS.map(([workflow, title, hint]) => {
      const disabled = workflow === 'reproduce-prod' && !allowed;
      const item = create('button', 'share-workflow');
      item.append(
        create('span', 'share-agent-name', title),
        create('span', 'share-hint', disabled ? 'Needs a connection you allowed agents to fetch from' : hint),
      );
      item.disabled = disabled;
      scope.click(item, () => ask(workflow));
      return item;
    });
    if (!unread) return items;
    const nudge = create('div', 'share-nudge');
    const minutes = Math.max(3, Math.floor((Date.now() - (data.agentAsk?.sharedAt ?? 0)) / 60_000));
    nudge.append(create('span', 'share-hint', `No agent has read this share in ${minutes} minutes`));
    const setup = data.agentSetup;
    const agent = !setup?.external
      ? undefined
      : !setup.connected.includes('Claude Code')
        ? 'claude'
        : !setup.connected.includes('Codex')
          ? 'codex'
          : undefined;
    if (agent) {
      const connect = create(
        'button',
        'share-toggle primary',
        `Connect ${agent === 'claude' ? 'Claude Code' : 'Codex'}`,
      );
      scope.click(connect, () => {
        popover.close();
        post({ type: 'connectAgent', agent });
      });
      nudge.append(connect);
    }
    const copy = create('button', agent ? 'share-toggle' : 'share-toggle primary', 'Copy prompt');
    copy.title = 'Copy a prompt that has your agent read the shared logs and fix the errors in view';
    scope.click(copy, () => ask('triage', true));
    nudge.append(copy);
    return [nudge, ...items];
  }

  /** The button: Ask agent, or while sharing, whether an agent reads it; checked again when the share would go stale. */
  function label(data: ShareData): void {
    clearTimeout(timer);
    const now = Date.now();
    const { text, state } = askLabel(data, now);
    setLabel(elements.shareAgent, text);
    elements.shareAgent.dataset.share = state;
    elements.shareAgent.title =
      state === 'off'
        ? 'Ask an agent to fix errors, verify a change, or explain slow requests'
        : state === 'unread'
          ? 'Logs are shared, but no agent has read them yet. Click to connect an agent or copy a prompt.'
          : `${text}. Click for workflows, agents, and Stop sharing.`;
    const since = data.agentAsk?.sharedAt;
    if (state === 'on' && since !== undefined && !data.agentAsk?.read)
      timer = setTimeout(() => last && render(last), Math.max(0, since + UNREAD_MS - now) + 50);
    return void (elements.shareAsk.dataset.unread = String(state === 'unread'));
  }

  function render(data: ShareData): void {
    label(data);
    const unread = elements.shareAsk.dataset.unread === 'true';
    const next = JSON.stringify([
      data.connections?.map((item) => item.agents && item.mapped),
      unread && data.agentSetup,
    ]);
    if (next !== elements.shareAsk.dataset.signature) {
      elements.shareAsk.dataset.signature = next;
      elements.shareAsk.replaceChildren(...askSection(data, unread));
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

  return {
    open: () => popover.open(),
    update(data: ShareData): void {
      const status = data.agentSharing;
      sharing = Boolean(status?.active);
      last = data;
      render(data);
      fixBanner(data.agentAsk?.fixes?.[0]);
      const runs = sharing
        ? status.sources.reduce((sum, source) => sum + (source.runs?.length ?? source.sessions), 0)
        : 0;
      if (sharing) scopeAll = status.scope !== 'selected';
      elements.shareState.textContent = sharing
        ? scopeAll
          ? 'On · everything'
          : `On · ${runs} run${runs === 1 ? '' : 's'}`
        : 'Off';
      elements.shareState.classList[sharing ? 'add' : 'remove']('on');
      elements.shareScopeAll.checked = scopeAll;
      elements.shareScopeRuns.checked = !scopeAll;
      elements.shareSpecificRuns.hidden = scopeAll;
      elements.shareRunsHint.textContent =
        sharing && !scopeAll
          ? `${runs} run${runs === 1 ? '' : 's'} shared; later commands stay private`
          : 'Choose runs; later commands stay private';
      elements.shareToggle.textContent = sharing ? 'Stop sharing' : 'Start sharing';
      elements.shareToggle.classList[sharing ? 'remove' : 'add']('primary');
      elements.shareMenuButton.classList[sharing ? 'add' : 'remove']('sharing');
      // An agent reads only while something is shared.
      const readers = sharing ? data.agentClients : [];
      // Agents fetch with a search, so a database without a mapped log table cannot be offered.
      const connections = (data.connections ?? []).filter((connection) => connection.mapped);
      const next = JSON.stringify([
        data.agentSetup,
        readers,
        connections.map((connection) => [connection.id, connection.label, connection.agents]),
      ]);
      if (next === signature) return;
      signature = next;
      elements.shareAgentList.replaceChildren(
        ...agentElements(agentRows(data.agentSetup, readers), scope, (agent) => {
          popover.close();
          post({ type: 'connectAgent', agent });
        }),
      );
      elements.shareProduction.hidden = !connections.length;
      elements.shareConnectionList.replaceChildren(...connectionList(connections));
    },
  };
}
