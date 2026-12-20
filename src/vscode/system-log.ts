import * as vscode from 'vscode';
import {
  normalizeSystemLine,
  SYSTEM_LOG_NAMES,
  systemLogChoices,
  systemLogCommand,
  systemLogKind,
} from '../core/system-logs';
import type { LogsController } from './logs-controller';

/**
 * Follow System Log: pick one of this machine's logs, and follow it as a run of its own. The command reads
 * nothing from the workspace, and starts from the extension host's folder, so it needs no trust.
 */
export async function followSystemLog(
  controller: Pick<LogsController, 'runner' | 'registry'>,
  platform: string = process.platform,
  systemRoot: string | undefined = process.env.SystemRoot,
): Promise<void> {
  const kind = systemLogKind(platform);
  if (!kind) {
    void vscode.window.showWarningMessage('Logline can follow system logs on Windows, macOS, and Linux only.');
    return;
  }
  const choice = await vscode.window.showQuickPick(
    systemLogChoices(kind).map((option) => ({ ...option })),
    { title: `Follow ${SYSTEM_LOG_NAMES[kind]}` },
  );
  if (!choice) return;
  let name = '';
  if (choice.ask) {
    name =
      (await vscode.window.showInputBox({
        title: choice.label.replace('…', ''),
        prompt: choice.ask.prompt,
        placeHolder: choice.ask.placeHolder,
        ignoreFocusOut: true,
      })) ?? '';
    if (!name.trim()) return;
  }
  const command = systemLogCommand(kind, choice.id, name, systemRoot);
  if (!command) return;
  let id: string | undefined;
  id = controller.runner.run(
    command.command,
    undefined,
    { id: command.id, label: command.label, transformLine: (line) => normalizeSystemLine(kind, line) },
    undefined,
    undefined,
    command.args,
    (code) => {
      // A log that failed before it printed anything, such as a missing program, has nothing in its run to
      // say why; one that printed its reason, or was stopped, needs no notice.
      const record = id ? controller.registry.records.get(id) : undefined;
      if (!record || record.status !== 'failed' || record.events > 0) return;
      void vscode.window.showWarningMessage(
        `Logline could not follow ${SYSTEM_LOG_NAMES[kind]}: ${record.error ?? `${command.command} exited with code ${code}`}.`,
      );
    },
  );
  // The same log already followed shows its run, which is still going.
  await vscode.commands.executeCommand('logline.showLogs');
}
