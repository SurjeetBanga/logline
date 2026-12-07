import * as vscode from 'vscode';
import { statusItems } from '../../core/status';
import type { OverviewCommand, OverviewRequest } from '../../protocol/overview';
import type { LogsController } from '../logs-controller';
import { statusInput } from '../status/status';
import type { OverviewHost } from './overview-provider';
import { overviewView } from './overview-view';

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
  }
}

/** What the overview reads of the watched saved searches. */
export interface OverviewWatches {
  count(id: string): number;
  /** The search was shown: its count starts again. */
  seen(id: string): void;
}

export function runOverviewRequest(
  controller: LogsController,
  request: OverviewRequest,
  watches?: OverviewWatches,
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
    case 'applySearch':
      if (!controller.searches.savedSearches().some((search) => search.id === request.id)) return Promise.resolve();
      watches?.seen(request.id);
      return controller.applySearch(request.id);
    case 'watchSearch':
      if (controller.searches.setWatch(request.id, request.watch)) {
        controller.usage?.panelAction('watch_search');
        controller.notifications.notify();
      }
      return Promise.resolve();
    case 'runStatus': {
      // The fix is looked up again here, so the page can only ask for what Show Status offers now.
      const action = statusItems(statusInput(controller)).find((item) => item.area === request.area)?.action;
      return action
        ? Promise.resolve(vscode.commands.executeCommand(action.command, ...(action.args ?? [])))
        : Promise.resolve();
    }
  }
}

/** The overview of this window's Logline. `errors` is the retained errors the status bar counts. */
export function controllerOverview(
  controller: LogsController,
  errors: () => number,
  watches?: OverviewWatches,
): OverviewHost {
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
        errors: errors(),
        servers: controller.registry.serverSummaries(
          [
            ...config.get<{ id: string; label: string }[]>('servers', []),
            ...connections.map((connection) => ({ id: connection.sourceId, label: connection.label })),
          ],
          store,
        ),
        events: (serverId) => store.serverEventCount(serverId),
        connections,
        searches: controller.searches.savedSearches(),
        matched: (id) => watches?.count(id) ?? 0,
        sharing: { active: sharing.active, sources: sharing.sources.length },
        agents: controller.agentBridge?.recentClients() ?? [],
      });
    },
    onChange: (listener) => controller.notifications.subscribe(() => listener()),
    run: (request) => runOverviewRequest(controller, request, watches),
    opened: () => {
      if (counted) return;
      counted = true;
      controller.usage?.record('view_opened', { view: 'overview', from: 'other' });
    },
  };
}
