/** The buttons of an empty Logs panel: ways to get logs in, and for a terminal that cannot be read, what to do. */
export const EMPTY_ACTIONS = [
  'capture',
  'openFile',
  'connection',
  'agent',
  'runCommand',
  'shellDocs',
  'powershell',
  'shellFix',
] as const;
export type EmptyAction = (typeof EMPTY_ACTIONS)[number];
/** The empty panel's buttons that run an editor command; the rest the editor handles itself. */
export const EMPTY_COMMANDS: Partial<Record<EmptyAction, string>> = {
  connection: 'logline.addConnection',
  runCommand: 'logline.runCommand',
  powershell: 'logline.openReadablePowershell',
  shellFix: 'logline.fixShellIntegration',
  openFile: 'logline.followFile',
};
