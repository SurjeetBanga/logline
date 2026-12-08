import * as vscode from 'vscode';
import { groupErrors, type ErrorGroup } from '../../core/log-analysis';
import { statusItems } from '../../core/status';
import type { OverviewCommand, OverviewRequest } from '../../protocol/overview';
import type { LogsController } from '../logs-controller';
import { statusInput } from '../status/status';
import type { OverviewHost } from './overview-provider';
import { overviewView } from './overview-view';
import { ERRORS_QUERY } from '../status/capture-status';

/** What each overview button runs. */
function runCommand(controller: LogsController, command: OverviewCommand): Promise<unknown> {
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
    case 'showAgentSessions':
      return Promise.resolve(vscode.commands.executeCommand('logline.showAgentSessions'));
    case 'showErrors':
      return controller.showQuery(ERRORS_QUERY);
    case 'addLogs':
      return addLogs();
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

/**
 * Run what the overview asked for. An error group is looked up again by its key among `errorGroups`, so the page
 * can only name a group the overview lists.
 */
export function runOverviewRequest(
  controller: LogsController,
  request: OverviewRequest,
  errorGroups: () => readonly ErrorGroup[] = () => [],
): Promise<unknown> {
  switch (request.type) {
    case 'ready':
      return Promise.resolve();
    case 'command':
      return runCommand(controller, request.command);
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
      return controller.showQuery(group.query ?? `id:${group.sampleIds[group.sampleIds.length - 1]}`);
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
export function controllerOverview(controller: LogsController, errors: OverviewErrors): OverviewHost {
  // Grouping reads every retained error, so it is done again only when they change.
  let grouped: { mark: string; groups: ErrorGroup[] } | undefined;
  const errorGroups = (): ErrorGroup[] => {
    const ids = errors.ids();
    const mark = `${ids.length}:${ids[0]}:${ids[ids.length - 1]}`;
    if (grouped?.mark !== mark) {
      const events = ids.flatMap((id) => controller.store.find(id) ?? []);
      grouped = { mark, groups: groupErrors(events) };
    }
    return grouped.groups;
  };
  let counted = false;
  return {
    view: () => {
      const { config, store } = controller;
      const stats = store.stats();
      const sharing = controller.agentAccess.status();
      const connections = controller.connections.views();
      return overviewView({
        status: statusItems(statusInput(controller)),
        retained: stats.retained,
        bytes: stats.bytes,
        maxBytes: stats.maxBytes,
        errors: errors.ids().length,
        errorGroups: errorGroups(),
        servers: controller.registry.serverSummaries(
          [
            ...config.get<{ id: string; label: string }[]>('servers', []),
            ...connections.map((connection) => ({ id: connection.sourceId, label: connection.label })),
          ],
          store,
        ),
        events: (serverId) => store.serverEventCount(serverId),
        connections,
        ai: {
          sessionsEnabled: controller.agentSessions.enabled,
          sessions: controller.agentSessions.sessionStats(),
          sharing: { active: sharing.active, sources: sharing.sources.length },
          agents: controller.agentBridge?.recentClients() ?? [],
        },
      });
    },
    onChange: (listener) => {
      const subscription = controller.notifications.subscribe(() => listener());
      return { dispose: () => subscription.dispose() };
    },
    run: (request) => runOverviewRequest(controller, request, errorGroups),
    opened: () => {
      if (counted) return;
      counted = true;
      controller.usage?.record('view_opened', { view: 'overview', from: 'other' });
    },
  };
}
