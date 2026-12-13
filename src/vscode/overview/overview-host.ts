import * as vscode from 'vscode';
import { APP_ERRORS_QUERY, fromAgentSession } from '../../core/agents/agent-session';
import { groupErrors, type ErrorGroup } from '../../core/log-analysis';
import { statusItems } from '../../core/status';
import type { OverviewAi, OverviewCommand, OverviewRequest } from '../../protocol/overview';
import type { ClaudeUsage } from '../../core/agents/claude-usage';
import type { CodexUsage } from '../../core/agents/codex-usage';
import type { LogsController } from '../logs-controller';
import { statusInput } from '../status/status';
import { errorTitle } from './overview-items';
import type { OverviewHost } from './overview-trees';
import { overviewRequests, overviewView } from './overview-view';
import { operationQuery } from '../../core/analysis-requests';
import { RecentRequests, type RecentRequest } from '../../core/recent-requests';
import { preferredRunnable, type RunnableOrigin } from '../../core/runnables';
import { openRunUrl, overviewRuns, pickRunnable, rerun, startRunnable, type RunnableList } from './run-actions';

/** What the Run section reads: what the workspace can run, and hears when that changes. */
export interface OverviewRunnables extends RunnableList {
  onChange(listener: () => void): { dispose(): void };
}

const NO_RUNNABLES: OverviewRunnables = {
  get: () => [],
  find: () => undefined,
  onChange: () => ({ dispose: () => undefined }),
};

/** What a request may read beyond the controller: the listed error groups, runnables, and run addresses. */
export interface OverviewLookups {
  errorGroups(): readonly ErrorGroup[];
  runnables: RunnableList;
  /** The address a source's newest run printed, as the overview shows it. */
  url(serverId: string): string | undefined;
  /** An operation the Requests section lists. */
  request(operation: string): RecentRequest | undefined;
  /** The one source every listed error of a group came from, by its key; none when they came from several. */
  errorSource(key: string): string | undefined;
}

/** What each overview button runs. */
function runCommand(controller: LogsController, command: OverviewCommand, runnables: RunnableList): Promise<unknown> {
  switch (command) {
    case 'showLogs':
      return Promise.resolve(vscode.commands.executeCommand('logline.showLogs'));
    case 'addConnection':
      return Promise.resolve(vscode.commands.executeCommand('logline.addConnection'));
    case 'shareWithAgent':
      return controller.shareWithAgent();
    case 'stopSharing':
      controller.stopSharing();
      return Promise.resolve();
    case 'captureTerminals':
      return controller.toggleTerminalCapture(true);
    case 'openFile':
      return Promise.resolve(vscode.commands.executeCommand('logline.followFile'));
    case 'setUpAgent':
      return controller.setUpForAgent();
    case 'showStatus':
      return Promise.resolve(vscode.commands.executeCommand('logline.showStatus'));
    case 'openShare':
      return controller.requests.openShare();
    case 'showAgentSessions':
      return Promise.resolve(vscode.commands.executeCommand('logline.showAgentSessions'));
    case 'showErrors':
      // Every error group, each with its own Fix, in Analyze.
      return controller.showQuery(APP_ERRORS_QUERY, 'analysis');
    case 'addLogs':
      return addLogs();
    case 'pickRunnable':
      return pickRunnable(controller, runnables);
  }
}

/** The ways to bring logs in, each an existing command. */
const ADD_LOGS = [
  { label: 'Run Command', description: 'Run a command and capture its output', command: 'logline.runCommand' },
  { label: 'Follow Log File', description: 'Tail a file as it grows', command: 'logline.followFile' },
  { label: 'Open Browser with Capture', description: 'Capture a browser', command: 'logline.openBrowser' },
  {
    label: 'Enable Terminal Capture',
    description: 'Capture what runs in VS Code terminals',
    command: 'logline.enableTerminalCapture',
  },
  {
    label: 'Show Agent Sessions',
    description: 'Read Claude Code, Codex, and Copilot sessions',
    command: 'logline.showAgentSessions',
  },
];

/** Offer the ways to add logs, and run the one chosen. */
async function addLogs(): Promise<void> {
  const picked = await vscode.window.showQuickPick(ADD_LOGS, { title: 'Add logs' });
  if (picked) await vscode.commands.executeCommand(picked.command);
}

/** Count a run started from the Run section, and whether the window had captured nothing before it. */
function counted(controller: LogsController, origin: RunnableOrigin | 'command', again: boolean): void {
  controller.usage?.record('run_from_overview', { origin, again, first: controller.store.stats().retained === 0 });
}

/**
 * Run what the overview asked for. An error group is looked up again by its key among `errorGroups`, so the page
 * can only name a group the overview lists.
 */
export function runOverviewRequest(
  controller: LogsController,
  request: OverviewRequest,
  lookups: Partial<OverviewLookups> = {},
): Promise<unknown> {
  const errorGroups = lookups.errorGroups ?? (() => []);
  const runnables = lookups.runnables ?? NO_RUNNABLES;
  switch (request.type) {
    case 'ready':
      return Promise.resolve();
    case 'command':
      return runCommand(controller, request.command, runnables);
    case 'runRunnable': {
      // Only a runnable the workspace lists can be run, so the page cannot name a command of its own.
      const runnable = runnables.find(request.id);
      if (!runnable) return Promise.resolve();
      counted(controller, runnable.origin, false);
      return startRunnable(controller, runnable);
    }
    case 'rerun': {
      const origin = runnables.find(request.id)?.origin ?? (request.id.startsWith('debug:') ? 'launch' : 'command');
      return rerun(controller, runnables, request.id).then((started) => {
        if (started) counted(controller, origin, true);
      });
    }
    case 'openUrl':
      return openRunUrl(lookups.url?.(request.id));
    case 'fix': {
      const investigator = controller.investigator;
      if (!investigator) return Promise.resolve();
      if (request.action === 'again') return investigator.fixAgain(request.id);
      if (request.action === 'show') return investigator.showFix(request.id);
      if (request.action === 'changes') return Promise.resolve(vscode.commands.executeCommand('workbench.view.scm'));
      investigator.dismissFix(request.id);
      return Promise.resolve();
    }
    case 'showRequest': {
      // Only a listed operation can be shown, so the page cannot name a search of its own.
      const served = lookups.request?.(request.operation);
      if (!served) return Promise.resolve();
      if (request.trace && served.traceId) return controller.showTrace(served.traceId);
      return controller.showQuery(operationQuery(served.operation) ?? `id:${served.eventId}`);
    }
    case 'showSource':
      return controller.showSource(request.id);
    case 'stopSource':
      controller.stop(request.id);
      return Promise.resolve();
    case 'showSession': {
      // Only a session being listed can be shown, so the page cannot name a run of its own.
      const session = controller.agentSessions.sessionStats().find((stat) => stat.id === request.id);
      return session ? controller.showSource(session.serverId, session.id) : Promise.resolve();
    }
    case 'showError': {
      const group = errorGroups().find((entry) => entry.key === request.key);
      if (!group) return Promise.resolve();
      // The search box names the group, and the rail selects its source when all of it came from one.
      const query = group.query ?? `id:${group.sampleIds[group.sampleIds.length - 1]}`;
      const name = `Error: ${errorTitle(group.message)}`;
      const source = lookups.errorSource?.(group.key);
      return source
        ? controller.showSource(source, undefined, query, name)
        : controller.showQuery(query, undefined, name);
    }
    case 'investigateError': {
      const group = errorGroups().find((entry) => entry.key === request.key);
      if (!group || !controller.investigator) return Promise.resolve();
      return controller.investigator.investigate(
        {
          message: group.message,
          eventId: group.sampleIds[group.sampleIds.length - 1],
          ...(group.query ? { query: group.query } : {}),
          count: group.count,
          ...(group.location ? { location: group.location } : {}),
        },
        undefined,
        'overview',
      );
    }
    case 'runStatus': {
      // The fix is looked up again here, so the page can only ask for what Show Status offers now.
      const action = statusItems(statusInput(controller)).find((item) => item.area === request.area)?.action;
      return action
        ? Promise.resolve(vscode.commands.executeCommand(action.command, ...(action.args ?? [])))
        : Promise.resolve();
    }
  }
}

/** The errors the status bar counts: the ids of the retained errors, oldest first. */
export interface OverviewErrors {
  ids(): readonly number[];
}

/** The overview of this window's Logline. */
/** Today's AI usage as the status bar item reads it, and hears when it was read again. */
export interface OverviewAiUsage {
  latest(): { codex: CodexUsage; claude: ClaudeUsage; codexOn: boolean; claudeOn: boolean };
  onDidRead(listener: () => void): { dispose(): void };
}

/** The usage the Agents view shows: only an agent whose reading is on, and only once it read something. */
export function agentUsage(usage: OverviewAiUsage | undefined): OverviewAi['usage'] {
  if (!usage) return undefined;
  const { codex, claude, codexOn, claudeOn } = usage.latest();
  const read: NonNullable<OverviewAi['usage']> = {};
  if (codexOn && (codex.tokens > 0 || codex.limits.length > 0))
    read.codex = {
      tokens: codex.tokens,
      limits: codex.limits.map(({ window, usedPercent, resetsAt }) => ({ window, usedPercent, resetsAt })),
    };
  if (claudeOn && claude.tokens > 0) read.claude = { tokens: claude.tokens, cachedShare: claude.cachedShare };
  return read.codex || read.claude ? read : undefined;
}

export function controllerOverview(
  controller: LogsController,
  errors: OverviewErrors,
  runnables: OverviewRunnables = NO_RUNNABLES,
  aiUsage?: OverviewAiUsage,
): OverviewHost {
  // Grouping reads every retained error, so it is done again only when they change.
  /** The source of a group's newest sample, and whether every sample came from it. */
  type From = { serverId?: string; server?: string; only: boolean };
  let grouped:
    | { mark: string; groups: ErrorGroup[]; perRun: Map<string, number>; count: number; from: Map<string, From> }
    | undefined;
  const read = () => {
    const ids = errors.ids();
    const mark = `${ids.length}:${ids[0]}:${ids[ids.length - 1]}`;
    if (grouped?.mark !== mark) {
      // An agent's failed tool call is the agent's, not an error of the app: Agent sessions lists those.
      const events = ids.flatMap((id) => controller.store.find(id) ?? []).filter((event) => !fromAgentSession(event));
      const perRun = new Map<string, number>();
      for (const { sessionId } of events) if (sessionId) perRun.set(sessionId, (perRun.get(sessionId) ?? 0) + 1);
      const groups = groupErrors(events);
      // Where each group's errors came from, read from its last sample while the events are at hand.
      const byId = new Map(events.map((event) => [event.id, event]));
      const from = new Map<string, From>();
      for (const group of groups) {
        const event = byId.get(group.sampleIds[group.sampleIds.length - 1] ?? -1);
        const only = group.sampleIds.every((id) => byId.get(id)?.serverId === event?.serverId);
        if (event) from.set(group.key, { serverId: event.serverId, server: event.server, only });
      }
      grouped = { mark, groups, perRun, count: events.length, from };
    }
    return grouped;
  };
  const errorGroups = (): ErrorGroup[] => read().groups;
  // A dev server prints its address once, as it starts: what was found is kept for the run, so it is not looked for
  // again among newer logs it may have scrolled out of.
  const urls = new Map<string, string>();
  const runUrl = (sessionId: string): string | undefined => {
    const known = urls.get(sessionId);
    if (known) return known;
    const found = controller.recentLocalUrl(sessionId);
    if (found) urls.set(sessionId, found);
    return found;
  };
  /** What the Run section shows of each run, kept to answer Open for exactly the address it showed. */
  let shownUrls = new Map<string, string>();
  let counted = false;
  // Read as events arrive, a few at a time, rather than again over everything retained.
  const requests = new RecentRequests();
  return {
    view: () => {
      const { config, store } = controller;
      const stats = store.stats();
      const sharing = controller.agentAccess.status();
      const connections = controller.connections.views();
      const servers = controller.registry.serverSummaries(
        [
          ...config.get<{ id: string; label: string }[]>('servers', []),
          ...connections.map((connection) => ({ id: connection.sourceId, label: connection.label })),
        ],
        store,
      );
      const listed = runnables.get();
      const runs = overviewRuns({
        summaries: servers,
        records: controller.registry.records,
        runnables,
        errors: (sessionId) => read().perRun.get(sessionId) ?? 0,
        url: runUrl,
      });
      for (const id of urls.keys()) if (!controller.registry.records.has(id)) urls.delete(id);
      shownUrls = new Map(runs.flatMap((run) => (run.url ? [[run.id, run.url] as const] : [])));
      const preferred = preferredRunnable(listed);
      const usage = agentUsage(aiUsage);
      return overviewView({
        status: statusItems(statusInput(controller)),
        retained: stats.retained,
        bytes: stats.bytes,
        maxBytes: stats.maxBytes,
        errors: read().count,
        errorGroups: errorGroups(),
        errorSource: (group) => {
          const from = read().from.get(group.key);
          const runnable = from?.serverId ? listed.find((item) => item.id === from.serverId) : undefined;
          return runnable?.name ?? from?.server ?? from?.serverId;
        },
        servers,
        events: (serverId) => store.serverEventCount(serverId),
        connections,
        run: {
          runs,
          runnables: listed.map((item) => ({
            id: item.id,
            name: item.name,
            origin: item.origin,
            file: item.file,
            ...(item.command ? { command: item.command } : {}),
            ...(item.detail ? { detail: item.detail } : {}),
          })),
          ...(preferred ? { preferred: preferred.id } : {}),
        },
        fixes: controller.investigator?.fixStates() ?? [],
        requests: overviewRequests((requests.catchUp(store), requests.list())),
        ai: {
          sessionsEnabled: controller.agentSessions.enabled,
          sessions: controller.agentSessions.sessionStats(),
          sharing: { active: sharing.active, sources: sharing.sources.length },
          agents: controller.agentBridge?.recentClients() ?? [],
          connected: controller.sharing.agentSetup().connected.length > 0,
          ...(usage ? { usage } : {}),
        },
      });
    },
    onChange: (listener) => {
      const subscription = controller.notifications.subscribe(() => listener());
      const listed = runnables.onChange(() => listener());
      const fixes = controller.investigator?.onChange(() => listener());
      const read = aiUsage?.onDidRead(() => listener());
      return {
        dispose: () => {
          subscription.dispose();
          listed.dispose();
          fixes?.dispose();
          read?.dispose();
        },
      };
    },
    run: (request) =>
      runOverviewRequest(controller, request, {
        errorGroups,
        runnables,
        url: (id) => shownUrls.get(id),
        request: (operation) => requests.find(operation),
        errorSource: (key) => {
          const from = read().from.get(key);
          return from?.only ? from.serverId : undefined;
        },
      }),
    opened: () => {
      if (counted) return;
      counted = true;
      controller.usage?.record('view_opened', { view: 'overview', from: 'other' });
    },
  };
}
