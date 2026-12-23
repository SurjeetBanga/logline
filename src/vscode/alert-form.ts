import * as vscode from 'vscode';
import {
  alertName,
  DEFAULT_WINDOW_SECONDS,
  MAX_ALERT_NAME,
  searchProblem,
  sourceProblem,
  THRESHOLDS,
  thresholdProblem,
  windowProblem,
  type AlertKind,
  type AlertRule,
  type AlertSetting,
} from '../core/alert-rules';
import { spanSeconds, spanText } from '../core/alerts';

/** A source the form offers. */
export interface AlertSource {
  name: string;
  running: boolean;
  /** Whether Logline learns that its run ended, without which a stopped app would look silent. */
  ends: boolean;
}

// `kind` is a quick pick item's own property, for separators.
const KINDS: { alert: AlertKind; label: string; description: string }[] = [
  { alert: 'errorRate', label: '$(error) Error rate', description: 'More than a share of requests fail' },
  { alert: 'p95', label: '$(watch) Slow requests', description: 'Their p95 duration goes over a limit' },
  { alert: 'silence', label: '$(mute) Silence', description: 'A running source logs nothing for a while' },
];

/**
 * Ask what an alert measures, one native box at a time, starting from `current` when it is being changed. Undefined
 * when any of them is closed.
 */
export async function askAlert(
  sources: readonly AlertSource[],
  names: readonly string[],
  current?: AlertRule,
): Promise<AlertSetting | undefined> {
  const title = current ? `Edit Alert: ${current.name}` : 'Add Alert';
  const kinds = first(KINDS, ({ alert }) => alert === current?.kind);
  const kind = (await vscode.window.showQuickPick(kinds, { title, placeHolder: 'Alert me about…' }))?.alert;
  if (!kind) return undefined;
  const source = await askSource(
    title,
    kind === 'silence' ? sources.filter(({ ends }) => ends) : sources,
    current && (current.source ?? ''),
  );
  if (source === undefined) return undefined;

  let threshold: number | undefined;
  if (kind !== 'silence') {
    const known = current?.kind === kind ? current.threshold : THRESHOLDS[kind].fallback;
    const text = await ask(
      title,
      kind === 'errorRate'
        ? 'Fire when more than this percentage of requests fail'
        : 'Fire when the p95 is over, in ms',
      String(known),
      (value) => thresholdProblem(kind, numberOf(value)),
    );
    if (text === undefined) return undefined;
    threshold = numberOf(text);
  }

  const span = await ask(
    title,
    kind === 'silence' ? 'Fire after this long without a log, such as 2m or 90s' : 'Measured over the last, such as 2m',
    spanText(current?.windowSeconds ?? DEFAULT_WINDOW_SECONDS),
    (value) => windowProblem(spanSeconds(value)),
  );
  if (span === undefined) return undefined;
  const windowSeconds = spanSeconds(span)!;

  const search = await ask(
    title,
    'Only logs that match this search, such as path:/orders. Leave empty for all of them.',
    current?.search ?? '',
    searchProblem,
  );
  if (search === undefined) return undefined;

  const rule = { kind, threshold, windowSeconds, source };
  const name = await ask(title, 'Name', current?.name ?? freeName(suggestedName(rule), names), (value) => {
    if (!alertName(value)) return 'Enter a name.';
    if (value.trim().length > MAX_ALERT_NAME) return `The name must be at most ${MAX_ALERT_NAME} characters.`;
    const taken = names.includes(alertName(value)) && alertName(value) !== current?.name;
    return taken ? 'Another alert has this name.' : undefined;
  });
  if (name === undefined) return undefined;
  return {
    name: alertName(name),
    kind,
    ...(threshold !== undefined ? { threshold } : {}),
    windowSeconds,
    ...(source ? { source } : {}),
    ...(search ? { search } : {}),
  };
}

/** The source to watch, `current` first: '' is every source. Undefined when closed. */
async function askSource(
  title: string,
  sources: readonly AlertSource[],
  current: string | undefined,
): Promise<string | undefined> {
  const names = new Map(sources.map((source) => [source.name, source.running]));
  if (current && !names.has(current)) names.set(current, false);
  const every = { label: 'Every source', description: 'Measured together', name: '' };
  const other = { label: 'Another source…', description: 'A name, with * for any text', name: undefined };
  const items = [
    ...[...names]
      // A name the setting could not hold can still be typed in part, with a `*`.
      .filter(([name]) => name.trim() && !sourceProblem(name))
      .map(([name, running]) => ({ label: name, description: running ? 'running' : '', name })),
    every,
  ];
  const picked = await vscode.window.showQuickPick<{ label: string; description: string; name?: string }>(
    [...(current === undefined ? items : first(items, ({ name }) => name === current)), other],
    { title, placeHolder: 'Which source?' },
  );
  if (!picked) return undefined;
  if (picked.name !== undefined) return picked.name;
  return ask(title, 'The source’s name, with * for any text, such as api*', '', (value) =>
    value.trim() ? sourceProblem(value) : 'Enter a name.',
  );
}

async function ask(
  title: string,
  prompt: string,
  value: string,
  problem: (value: string) => string | undefined,
): Promise<string | undefined> {
  const text = await vscode.window.showInputBox({ title, prompt, value, ignoreFocusOut: true, validateInput: problem });
  return text?.trim();
}

/** The item being changed, first, so Enter keeps it. */
function first<T>(items: readonly T[], is: (item: T) => boolean): T[] {
  return [...items.filter(is), ...items.filter((item) => !is(item))];
}

/** A number as typed, with the unit someone may write after it. */
function numberOf(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*(?:%|ms)?$/.exec(text.trim());
  return match ? Number(match[1]) : undefined;
}

function suggestedName(rule: { kind: AlertKind; threshold?: number; windowSeconds: number; source: string }): string {
  const source = rule.source.slice(0, 40);
  if (rule.kind === 'silence') return `${source || 'Everything'} silent for ${spanText(rule.windowSeconds)}`;
  const what = rule.kind === 'errorRate' ? `errors over ${rule.threshold}%` : `p95 over ${rule.threshold} ms`;
  return source ? `${source} ${what}` : what.replace(/^e/, 'E');
}

/** The name, numbered when an alert has it already. */
function freeName(name: string, taken: readonly string[]): string {
  let free = alertName(name);
  for (let index = 2; taken.includes(free); index++) free = `${alertName(name)} (${index})`;
  return free;
}
