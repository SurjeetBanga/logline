import * as vscode from 'vscode';
import { type LogsLocation, type LogsSurfaces, SIDE_CONTEXT, supportsSecondarySideBar } from './logs-surfaces';

export const LOCATION_SETTING = 'preferredLocation';
const LOCATIONS: readonly LogsLocation[] = ['panel', 'secondarySideBar', 'editor'];

/** `logline.preferredLocation`, with anything unknown read as the panel. */
export function logsLocation(): LogsLocation {
  const value = vscode.workspace.getConfiguration?.('logline').get<string>(LOCATION_SETTING, 'panel');
  return LOCATIONS.includes(value as LogsLocation) ? (value as LogsLocation) : 'panel';
}

/**
 * Where the Logs open: Show Logs, Open Logs in Side Bar, in Panel, and in New Tab, and the context key that shows
 * the Logs view in the secondary side bar instead of the panel.
 */
export function registerLogsLocation(surfaces: LogsSurfaces, openEditor: () => void): vscode.Disposable[] {
  const sideBar = supportsSecondarySideBar();
  const sync = () =>
    Promise.resolve(
      vscode.commands.executeCommand('setContext', SIDE_CONTEXT, sideBar && logsLocation() === 'secondarySideBar'),
    );
  void sync();
  const move = async (location: LogsLocation) => {
    await vscode.workspace
      .getConfiguration('logline')
      .update(LOCATION_SETTING, location, vscode.ConfigurationTarget.Global);
    // The view the context key hides is gone before the other is shown.
    await sync();
    await surfaces.show(surfaces.preferred());
  };
  return [
    vscode.workspace.onDidChangeConfiguration?.((event) => {
      if (event.affectsConfiguration(`logline.${LOCATION_SETTING}`)) void sync();
    }) ?? { dispose() {} },
    vscode.commands.registerCommand('logline.openLogsInSideBar', async () => {
      if (sideBar) return move('secondarySideBar');
      const choice = await vscode.window.showInformationMessage(
        'This version of VS Code cannot put the Logs in the secondary side bar from a setting. Drag the Logs tab from the panel to the secondary side bar instead.',
        'Show Logs',
      );
      if (choice) await surfaces.show('panel');
    }),
    vscode.commands.registerCommand('logline.openLogsInPanel', () => move('panel')),
    vscode.commands.registerCommand('logline.openLogsInEditor', () => openEditor()),
  ];
}
