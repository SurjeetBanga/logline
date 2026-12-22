import * as vscode from 'vscode';
import type { Runnable } from '../../core/runnables';
import type { ServerConfig, SessionSummary } from '../../core/types';
import type { ServerSummary } from '../../capture/session-registry';
import type { OverviewRun } from '../../protocol/overview';

// The Run section's actions: start what the workspace can run, start a run again, and open the address it printed.
// Commands run through Logline's own runner, so their output is captured without shell integration; a launch
// configuration starts a debug session, which Logline captures already.

/** What the actions need of the window. */
export interface RunHost {
  runner: {
    run(
      command: string,
      cwd: string | undefined,
      server: ServerConfig,
      output?: undefined,
      env?: Record<string, string>,
    ): unknown;
  };
  registry: { records: Map<string, SessionSummary> };
  stop(serverId: string): void;
  showSource(sourceId: string): Promise<void>;
}

/** What a runnable can be found by. */
export interface RunnableList {
  get(): readonly Runnable[];
  find(id: string): Runnable | undefined;
}

/** The kinds of source a run of the Run section comes from. */
const RUN_KINDS = new Set(['process', 'task', 'debug']);
/** The most runs listed. */
export const OVERVIEW_RUNS_MAX = 5;
/** How long a restart waits for the run it stopped to end. */
const RESTART_WAIT_MS = 6000;
const RESTART_POLL_MS = 100;

/** What a run of a runnable is called in the Logs panel's sources. */
export function runLabel(runnable: Runnable): string {
  if (runnable.origin === 'npm') return runnable.command ?? runnable.name;
  if (runnable.origin === 'compose') return `${runnable.name} (compose)`;
  return runnable.name;
}

const live = (record: SessionSummary) => record.status === 'running' || record.status === 'stopping';

function trusted(): boolean {
  if (vscode.workspace.isTrusted) return true;
  void vscode.window.showWarningMessage('Trust this workspace before running its commands.');
  return false;
}

/** Start a runnable: a command through the runner, a launch configuration as a debug session. */
export async function startRunnable(host: RunHost, runnable: Runnable): Promise<boolean> {
  if (!trusted()) return false;
  if (runnable.origin === 'launch') {
    const folder =
      vscode.workspace.workspaceFolders?.find((candidate) => candidate.uri.fsPath === runnable.cwd) ??
      vscode.workspace.workspaceFolders?.[0];
    return Boolean(await vscode.debug.startDebugging(folder, runnable.name));
  }
  if (!runnable.command) return false;
  const label = runLabel(runnable);
  host.runner.run(
    runnable.command,
    runnable.cwd,
    { id: runnable.id, label, command: runnable.command },
    undefined,
    runnable.env,
  );
  await host.showSource(runnable.id);
  return true;
}

/** The newest run of a source. */
function newestRun(host: RunHost, serverId: string): SessionSummary | undefined {
  let newest: SessionSummary | undefined;
  for (const record of host.registry.records.values())
    if (record.serverId === serverId && (!newest || record.startedAt > newest.startedAt)) newest = record;
  return newest;
}

/** Whether Logline can start a source's newest run again: a runnable, a command it ran, or a launch configuration. */
export function canRerun(runnables: RunnableList, record: SessionSummary): boolean {
  // A followed container or pod runs without a shell and reads its lines its own way; running its command
  // text again would do neither. It is followed again from its command, into the same source.
  if (record.serverId.startsWith('docker:') || record.serverId.startsWith('k8s:')) return false;
  return (
    runnables.find(record.serverId) !== undefined ||
    (record.owned === true && Boolean(record.command)) ||
    record.serverId.startsWith('debug:')
  );
}

/** Whether a source's newest run has ended and Logline can start it again, as a fix is checked. */
export function endedAndRerunnable(host: RunHost, runnables: RunnableList, serverId: string): boolean {
  const record = newestRun(host, serverId);
  return record !== undefined && !live(record) && canRerun(runnables, record);
}

async function ended(host: RunHost, serverId: string, wait: (ms: number) => Promise<void>): Promise<boolean> {
  for (let waited = 0; waited < RESTART_WAIT_MS; waited += RESTART_POLL_MS) {
    if (![...host.registry.records.values()].some((record) => record.serverId === serverId && live(record)))
      return true;
    await wait(RESTART_POLL_MS);
  }
  return false;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Start a source's newest run again; one still running is stopped first, so this restarts it. */
export async function rerun(
  host: RunHost,
  runnables: RunnableList,
  serverId: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<boolean> {
  const record = newestRun(host, serverId);
  const runnable = runnables.find(serverId);
  if (!record && !runnable) return false;
  if (record && !runnable && !canRerun(runnables, record)) return false;
  if (!trusted()) return false;
  if (record && live(record)) {
    host.stop(serverId);
    if (!(await ended(host, serverId, wait))) {
      void vscode.window.showWarningMessage(`${record.server} did not stop, so it was not started again.`);
      return false;
    }
  }
  if (runnable) return startRunnable(host, runnable);
  if (record!.serverId.startsWith('debug:'))
    return Boolean(
      await vscode.debug.startDebugging(
        vscode.workspace.workspaceFolders?.[0],
        record!.serverId.slice('debug:'.length),
      ),
    );
  host.runner.run(record!.command!, record!.cwd, {
    id: record!.serverId,
    label: record!.server,
    command: record!.command!,
  });
  return true;
}

/** What the Run section needs to describe the runs. */
export interface RunsInput {
  summaries: readonly ServerSummary[];
  records: ReadonlyMap<string, SessionSummary>;
  runnables: RunnableList;
  /** Retained errors of a run. */
  errors(sessionId: string): number;
  /** The newest local address a run printed. */
  url(sessionId: string): string | undefined;
}

/** The newest run of each command, task, and debug configuration, running ones first, then newest first. */
export function overviewRuns(input: RunsInput): OverviewRun[] {
  const runs: (OverviewRun & { at: number })[] = [];
  for (const summary of input.summaries) {
    if (!summary.kind || !RUN_KINDS.has(summary.kind) || !summary.lastSession) continue;
    const record = input.records.get(summary.lastSession);
    if (!record) continue;
    const running = live(record);
    const url = running ? input.url(record.id) : undefined;
    runs.push({
      id: summary.id,
      label: summary.id === 'custom' ? (record.command ?? record.server) : summary.label,
      kind: summary.kind,
      state: record.status,
      ...(record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
      startedAt: record.startedAt,
      ...(record.endedAt !== undefined ? { endedAt: record.endedAt } : {}),
      ...(url ? { url } : {}),
      errors: input.errors(record.id),
      ...(summary.canStop ? { canStop: true } : {}),
      ...(canRerun(input.runnables, record) ? { canRerun: true } : {}),
      at: running ? Number.POSITIVE_INFINITY : (record.endedAt ?? record.startedAt),
    });
  }
  return runs
    .sort((a, b) => b.at - a.at || b.startedAt - a.startedAt)
    .slice(0, OVERVIEW_RUNS_MAX)
    .map(({ at: _at, ...run }) => run);
}

/** Open the address a source's newest run printed; only one Logline found there can be opened. */
export async function openRunUrl(url: string | undefined): Promise<void> {
  if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
}

/** Offer everything the workspace can run, and run the one chosen. */
export async function pickRunnable(host: RunHost, runnables: RunnableList): Promise<void> {
  type Item = vscode.QuickPickItem & { runnable?: Runnable };
  const items: Item[] = runnables.get().map((runnable) => ({
    label: runnable.name,
    description: runnable.detail ?? runnable.command ?? 'Debug',
    detail: runnable.file,
    runnable,
  }));
  items.push({ label: 'Run another command…', description: 'Type a command to run with its logs captured' });
  const picked = await vscode.window.showQuickPick(items, { title: 'Run with Logline', matchOnDescription: true });
  if (!picked) return;
  if (picked.runnable) await startRunnable(host, picked.runnable);
  else await vscode.commands.executeCommand('logline.runCommand');
}
