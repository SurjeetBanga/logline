import * as vscode from 'vscode';
import type { Ingestion } from '../capture/ingestion';
import type { Settings } from '../core/settings';
import { compileParsers, type ParserProblem, type ParserSetting } from '../core/text-parsers';

/** Capture reads lines with the rules `logline.parsers` gives from now on; a rule that cannot be used is reported. */
export function applyParsers(config: Settings, ingestion: Ingestion, report = reportProblems): void {
  const { parsers, problems } = compileParsers(config.get<ParserSetting[]>('parsers', []));
  ingestion.setParsers(parsers);
  if (problems.length) report(problems);
}

/** The warning for rules that cannot be used, naming each and the first one's problem. */
export function problemText(problems: readonly ParserProblem[]): string {
  const [first] = problems;
  if (problems.length === 1) return `Logline cannot use the parsing rule "${first.name}". ${first.problem}`;
  const names = problems.map((problem) => `"${problem.name}"`).join(', ');
  return `Logline cannot use ${problems.length} parsing rules: ${names}. "${first.name}": ${first.problem}`;
}

function reportProblems(problems: readonly ParserProblem[]): void {
  void vscode.window.showWarningMessage(problemText(problems), 'Open Settings').then((choice) => {
    if (choice) void vscode.commands.executeCommand('workbench.action.openSettings', 'logline.parsers');
  });
}
