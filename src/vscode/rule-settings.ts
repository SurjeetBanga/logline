import * as vscode from 'vscode';

/** Where a rule was written, or why it could not be. */
export type RuleSaved =
  | {
      where: 'workspace settings' | 'user settings';
      /** A rule of its name was there, and it took its place. */
      replaced: boolean;
      /** The user's rules were copied with it, as a workspace's list replaces theirs. */
      copied: boolean;
    }
  | { error: string };

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const nameOf = (rule: unknown) =>
  typeof rule === 'object' && rule !== null ? (rule as { name?: unknown }).name : undefined;

/**
 * Add a named rule to a setting that lists them, such as `parsers`, in the workspace's settings, or the user's without
 * a workspace, in place of the first one `same` knows by its name. Every other entry stays as written, even one
 * Logline cannot use yet, such as a rule still being written.
 */
export function saveRule(setting: string, rule: object, same: (name: unknown) => boolean): Promise<RuleSaved> {
  const workspace = !!vscode.workspace.workspaceFolders?.length;
  const inspected = vscode.workspace.getConfiguration('logline').inspect<unknown>(setting);
  // A workspace's list takes the place of the user's, so the first rule saved there brings theirs with it.
  const brought = workspace && !Array.isArray(inspected?.workspaceValue) ? list(inspected?.globalValue) : [];
  const current = brought.length ? brought : list(workspace ? inspected?.workspaceValue : inspected?.globalValue);
  return write(setting, current, rule, same, workspace, brought.length > 0);
}

/** Change a rule, or remove it when `rule` is undefined, in the settings that list it now. */
export function changeRule(
  setting: string,
  rule: object | undefined,
  same: (name: unknown) => boolean,
): Promise<RuleSaved> {
  const inspected = vscode.workspace.getConfiguration('logline').inspect<unknown>(setting);
  const workspace = Array.isArray(inspected?.workspaceValue);
  const current = list(workspace ? inspected?.workspaceValue : inspected?.globalValue);
  return write(setting, current, rule, same, workspace, false);
}

async function write(
  setting: string,
  current: unknown[],
  rule: object | undefined,
  same: (name: unknown) => boolean,
  workspace: boolean,
  copied: boolean,
): Promise<RuleSaved> {
  const at = current.findIndex((existing) => same(nameOf(existing)));
  const next = [...current];
  next.splice(at >= 0 ? at : next.length, at >= 0 ? 1 : 0, ...(rule ? [rule] : []));
  try {
    await vscode.workspace
      .getConfiguration('logline')
      .update(setting, next, workspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
  } catch (error) {
    return { error: (error as Error).message };
  }
  return { where: workspace ? 'workspace settings' : 'user settings', replaced: at >= 0, copied };
}
