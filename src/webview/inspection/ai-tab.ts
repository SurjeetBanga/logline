import type { AgentSessionsMessage } from '../../protocol/agent-messages';
import type { HostMessage, Snapshot } from '../../protocol/messages';
import type { Elements } from '../dom';
import { create, setStatus } from '../dom';
import type { EventScope } from '../event-scope';
import type { createInspector } from '../inspector';
import { agentElements, agentRows, postStep } from '../share-panel';
import type { ViewerState } from '../state';
import type { TabRailItem } from '../tab-rail';
import type { WebviewApi } from '../types';
import type { ViewName } from '../views';
import { createAiCalls } from './ai-calls';
import {
  AI_SECTIONS,
  connectionRows,
  defaultSection,
  fixCards,
  readLine,
  sessionTable,
  sharingSummary,
  type AiData,
  type AiSection,
} from './ai-sections';

// Agents work in bursts, so a shown list of their sessions is asked for again at most this often.
const SESSIONS_MS = 5000;

const SECTIONS: Record<AiSection, [label: string, icon: string, status: string]> = {
  fixes: ['Fixes', 'fix', 'Errors handed to an agent, newest first, and where each fix stands'],
  sharing: ['Sharing', 'share', 'What agents can read, which agents read it, and where they may fetch from'],
  sessions: ['Agent sessions', 'agent', 'Claude Code, Codex, and Copilot sessions in this workspace'],
  calls: ['LLM calls', 'chat', ''],
};

/**
 * The AI tab: one place for working with agents. Its rail chooses Fixes (errors handed to an agent and where each
 * stands), Sharing (what agents read, and who reads it), Agent sessions (Claude Code, Codex, and Copilot in this
 * workspace), or LLM calls (the app's own GenAI spans, with their own filters below the sections).
 */
export function createAiTab(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  state: ViewerState,
  panel: {
    views: { active(): ViewName; show(view: 'aiCalls'): void };
    inspector: ReturnType<typeof createInspector>;
    rail(title: string, items: TabRailItem[]): void;
    showTrace(traceId: string): void;
    formatTime(ms: number): string;
    receiver(): { running: boolean; endpoint?: string };
    /** Opens Ask agent, where what is shared is chosen. */
    openShare(): void;
    /** Shows a session's run in the Logs tab. */
    showSession(serverId: string, runId: string): void;
    saveState(): void;
  },
) {
  let data: AiData | undefined;
  let calls = 0;
  let callItems: TabRailItem[] = [];
  let sessions: Omit<AgentSessionsMessage, 'type'> | undefined;
  let sessionsAt = -Infinity;
  let signature = '';
  /** The section shown, kept while the tab is; opening the tab again chooses afresh. */
  let current: AiSection | undefined;
  /** The section shown: the one last chosen, else the one the data suggests. */
  const section = (): AiSection =>
    current ?? AI_SECTIONS.find((name) => name === state.aiSection) ?? defaultSection(data, calls);
  const shown = () => panel.views.active() === 'aiCalls';

  const aiCalls = createAiCalls(elements, api, scope, {
    showTrace: panel.showTrace,
    formatTime: panel.formatTime,
    // A call opened from elsewhere, such as a trace's GenAI chip, shows among the LLM calls.
    revealList: () => {
      current = 'calls';
      signature = 'calls';
      if (!shown()) panel.views.show('aiCalls');
      render();
    },
    inspect: (title, tooltip) => {
      if (!shown() || section() !== 'calls') aiCalls.show();
      const content = { title, tooltip, nav: [elements.aiCallNavigation], body: [elements.aiCallView] };
      // The same call's title arrives with its conversation; another call replaces the one shown.
      if (panel.inspector.kind() === 'aiCall') panel.inspector.update('aiCall', content);
      else panel.inspector.open('aiCall', content, { closed: () => aiCalls.close() });
    },
    inspecting: () => panel.inspector.kind() === 'aiCall',
    rail: (_title, items) => {
      callItems = items;
      rail();
    },
    listVisible: () => shown() && section() === 'calls',
    receiver: panel.receiver,
  });

  function loadSessions(force = false): void {
    if (!force && Date.now() - sessionsAt < SESSIONS_MS) return;
    sessionsAt = Date.now();
    api.postMessage({ type: 'agentSessions' });
  }

  /** The sections with their counts, then, on LLM calls, its own filters. */
  function rail(): void {
    const shownSection = section();
    const fixes = data?.agentAsk?.fixes?.length ?? 0;
    const readers = data?.agentSharing?.active ? (data.agentClients?.length ?? 0) : 0;
    const meta: Record<AiSection, string> = {
      fixes: fixes ? String(fixes) : '',
      sharing: data?.agentSharing?.active ? (readers ? String(readers) : 'On') : 'Off',
      sessions: sessions?.enabled ? String(sessions.sessions.length) : sessions ? 'Off' : '',
      calls: calls ? calls.toLocaleString() : '',
    };
    panel.rail('AI', [
      ...AI_SECTIONS.map((name): TabRailItem => {
        const [label, icon] = SECTIONS[name];
        return {
          kind: 'item',
          key: `section:${name}`,
          label,
          icon,
          meta: meta[name],
          selected: name === shownSection,
          onSelect: () => {
            api.postMessage({ type: 'panelAction', action: `ai_${name}` });
            choose(name);
          },
        };
      }),
      ...(shownSection === 'calls' && callItems.length
        ? [{ kind: 'group', label: 'Calls' } as TabRailItem, ...callItems]
        : []),
    ]);
  }

  function choose(name: AiSection): void {
    state.aiSection = name;
    panel.saveState();
    if (name === section()) return rail();
    if (section() === 'calls') {
      aiCalls.hide();
      panel.inspector.close('aiCall');
    }
    current = name;
    signature = '';
    render();
  }

  /** What the shown section draws from, so it is drawn again only when that changed. */
  function basis(name: AiSection, now: number): unknown {
    if (name === 'sessions') return [sessions, Math.floor(now / 30_000)];
    if (name === 'fixes') return data?.agentAsk?.fixes;
    const { agentSharing, agentSetup, agentClients, agentAsk, connections } = data ?? {};
    return [
      agentSharing,
      agentSetup,
      agentClients,
      agentAsk?.sharedAt,
      agentAsk?.readers,
      connections?.map((item) => [item.id, item.label, item.mapped, item.agents]),
      Math.floor(now / 30_000),
    ];
  }

  /** Draws the shown section, only when what it shows changed, so focus and scroll stay put. */
  function render(): void {
    if (!shown()) return;
    const name = section();
    elements.aiCallsView.dataset.section = name;
    elements.aiSection.hidden = name === 'calls';
    rail();
    if (name === 'calls') {
      if (signature === 'calls') return;
      signature = 'calls';
      return aiCalls.show();
    }
    if (name === 'sessions') loadSessions();
    const now = Date.now();
    const next = JSON.stringify([name, basis(name, now)]);
    if (next === signature) return;
    signature = next;
    const empty = emptyStatus(name);
    setStatus(elements.aiCallsStatus, empty ?? SECTIONS[name][2], empty !== undefined);
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.key;
    elements.aiSection.replaceChildren(...content(name, now));
    if (focused)
      [...elements.aiSection.querySelectorAll<HTMLElement>('[data-key]')]
        .find((node) => node.dataset.key === focused)
        ?.focus();
  }

  /** What the status announces while a section has nothing to list, as its card says; else nothing. */
  function emptyStatus(name: AiSection): string | undefined {
    if (name === 'fixes') return data?.agentAsk?.fixes?.length ? undefined : 'No fixes yet';
    if (name !== 'sessions' || !sessions) return undefined;
    if (!sessions.enabled) return 'Agent sessions are off';
    return sessions.sessions.length ? undefined : 'No agent sessions yet';
  }

  function content(name: AiSection, now: number): HTMLElement[] {
    if (name === 'fixes') return fixCards(data?.agentAsk?.fixes ?? []);
    if (name === 'sessions') return sessionTable(sessions, now);
    const sharing = Boolean(data?.agentSharing?.active);
    const rows = agentRows(data?.agentSetup, sharing ? data?.agentClients : [], sharing).map((row) => ({
      ...row,
      detail: (sharing && readLine(row.name, data!, now)) || row.detail,
    }));
    const agents = create('div', 'share-agent-list ai-list');
    agents.append(
      ...agentElements(
        rows,
        scope,
        (agent) => api.postMessage({ type: 'connectAgent', agent }),
        (name) => `Connect ${name}`,
        (step) => postStep(api, step),
      ),
    );
    return [
      ...sharingSummary(data ?? ({} as AiData)),
      create('h4', 'ai-heading', 'Agents'),
      agents,
      ...connectionRows(data?.connections ?? []),
    ];
  }

  function act(target: HTMLElement | null, event: Event): void {
    const button = target?.closest<HTMLElement>('[data-action]');
    const name = button?.dataset.action;
    const value = button?.dataset.value ?? '';
    if (name === 'show' || name === 'again' || name === 'changes' || name === 'dismiss')
      api.postMessage({ type: 'fixAction', id: value, action: name });
    else if (name === 'scope') {
      // Ask agent is a popover, which a click that reached the document would close again.
      event.stopPropagation();
      panel.openShare();
    } else if (name === 'share') api.postMessage({ type: 'shareWithAgent' });
    else if (name === 'stop') api.postMessage({ type: 'stopSharing' });
    else if (name === 'allow')
      api.postMessage({ type: 'connectionAgents', connectionId: value, enabled: button!.ariaPressed !== 'true' });
    else if (name === 'sessionsOn') api.postMessage({ type: 'showAgentSessions' });
    else if (name === 'session') {
      const session = sessions?.sessions.find((item) => item.id === value);
      if (session) panel.showSession(session.serverId, session.id);
    }
  }
  scope.click(elements.aiSection, (event) => act(event.target as HTMLElement, event));
  scope.listen(elements.aiSection, 'keydown', (event) => {
    const key = (event as KeyboardEvent).key;
    const target = event.target as HTMLElement;
    // A session's row opens with Enter or Space, as a button does.
    if ((key !== 'Enter' && key !== ' ') || target.dataset.action !== 'session') return;
    event.preventDefault();
    act(target, event);
  });

  return {
    aiCalls,
    /**
     * Opens the tab on the section given, or else on its own choice, loading what it shows. A section given is
     * shown, not chosen: the tab opens on its own choice again next time. With `focus`, its first action has focus.
     */
    show(name?: AiSection, focus = false): void {
      loadSessions(true);
      if (name && name !== 'calls' && shown() && section() === 'calls') {
        aiCalls.hide();
        panel.inspector.close('aiCall');
      }
      current = undefined;
      current = name ?? section();
      signature = '';
      panel.views.show('aiCalls');
      render();
      if (focus) elements.aiSection.querySelector<HTMLElement>('.share-toggle')?.focus();
    },
    hide(): void {
      aiCalls.hide();
    },
    /** The snapshot: fixes, sharing, and the count of LLM calls, which keep the shown section current. */
    update(snapshot: Snapshot): void {
      const { agentSharing, agentSetup, agentClients, agentAsk, connections } = snapshot;
      data = { agentSharing, agentSetup, agentClients, agentAsk, connections };
      calls = snapshot.aiCalls?.calls ?? 0;
      aiCalls.update(snapshot.aiCalls, snapshot.pricing);
      if (shown()) render();
    },
    /** A reply for the tab: the LLM calls, one call, or the agent sessions. */
    receive(message: HostMessage): boolean {
      if (message.type === 'aiCalls') aiCalls.receive(message.aiCalls);
      else if (message.type === 'aiCall') aiCalls.receiveCall(message);
      else if (message.type === 'agentSessions') {
        sessions = { enabled: message.enabled, sessions: message.sessions, costNote: message.costNote };
        if (shown()) render();
      } else return false;
      return true;
    },
  };
}
