// The alerts of the `logline.alerts` setting: what each measures, checked before it is used, since workspace settings
// are not Logline's own. alerts.ts measures them.
import { parseQuery, queryError } from './query/query';
import { stageIndex } from './query/stage';
import { sourceMatcher, type ParserProblem } from './text-parsers';

/** What an alert measures: the share of requests that fail, their p95 duration, or how long nothing was logged. */
export const ALERT_KINDS = ['errorRate', 'p95', 'silence'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** One alert as the setting gives it. */
export interface AlertSetting {
  name: string;
  kind: AlertKind;
  /** The percentage of requests, or the duration in ms, it fires above; a silence has none. */
  threshold?: number;
  /** How far back a rate or a p95 looks, or how long a silence lasts, before it fires. */
  windowSeconds?: number;
  /** The source it watches, by name or id, with `*` for any text; every source when left out. */
  source?: string;
  /** Only the logs this search finds. */
  search?: string;
}

/** An alert ready to be measured: its defaults filled in. */
export interface AlertRule extends AlertSetting {
  threshold: number;
  windowSeconds: number;
}

/** The most alerts a window measures. */
export const MAX_ALERTS = 20;
export const DEFAULT_WINDOW_SECONDS = 120;
export const WINDOW_SECONDS: readonly [number, number] = [10, 3600];
/** Each kind's threshold when a rule gives none, and what it may be. A rate over 99% could hardly be crossed. */
export const THRESHOLDS: Record<Exclude<AlertKind, 'silence'>, { fallback: number; min: number; max: number }> = {
  errorRate: { fallback: 5, min: 0, max: 99 },
  p95: { fallback: 1000, min: 1, max: 3_600_000 },
};
export const MAX_ALERT_NAME = 80;
/** Shorter than the longest search Logs reads, so a time range fits after it when the alert is opened. */
export const MAX_ALERT_SEARCH = 180;
const MAX_SOURCE = 200;
/** A source's wildcards become a regular expression, whose cost grows with each one. */
const MAX_WILDCARDS = 4;

/** What is wrong with a threshold of a kind, or undefined when it can be used. */
export function thresholdProblem(kind: Exclude<AlertKind, 'silence'>, value: unknown): string | undefined {
  const { min, max } = THRESHOLDS[kind];
  if (typeof value === 'number' && value >= min && value <= max) return undefined;
  return kind === 'errorRate'
    ? `The threshold must be a percentage from ${min} to ${max}.`
    : `The threshold must be a duration from ${min} to ${max} milliseconds.`;
}

export function windowProblem(value: unknown): string | undefined {
  const [min, max] = WINDOW_SECONDS;
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
    ? undefined
    : `The window must be a whole number of seconds from ${min} to ${max}.`;
}

export function sourceProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return 'The source must be text: a source’s name.';
  if (value.length > MAX_SOURCE) return `The source must be at most ${MAX_SOURCE} characters.`;
  if (value.split('*').length - 1 > MAX_WILDCARDS) return `The source may have at most ${MAX_WILDCARDS} wildcards (*).`;
  return undefined;
}

export function searchProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return 'The search must be text.';
  if (value.length > MAX_ALERT_SEARCH) return `The search must be at most ${MAX_ALERT_SEARCH} characters.`;
  const error = queryError(value);
  if (error) return `The search cannot be used: ${error}`;
  // An alert measures the logs a search finds, so a summary would be a number it does not use.
  if (stageIndex(value) >= 0)
    return 'The search ends in a summary. Leave out the | and what follows it; the kind says what is measured.';
  const timed = parseQuery(value).some((group) =>
    group.some(({ canonical }) => canonical === 'last' || canonical === 'timestamp' || canonical === 'time'),
  );
  return timed ? 'The search has a time range of its own; the alert’s window sets how far back it looks.' : undefined;
}

/** A rule's name as it is shown: on one line, so it reads the same in a hover as in the side bar. */
export function alertName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_ALERT_NAME) : '';
}

/** The alerts a setting gives that can be used, and what is wrong with each other one. */
export function readAlerts(value: unknown): { rules: AlertRule[]; problems: ParserProblem[] } {
  const rules: AlertRule[] = [];
  const problems: ParserProblem[] = [];
  if (!Array.isArray(value)) return { rules, problems };
  const names = new Set<string>();
  for (const [index, item] of value.entries()) {
    const given: Record<string, unknown> = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const name = alertName(given.name);
    const shown = name || `Alert ${index + 1}`;
    if (index >= MAX_ALERTS) {
      problems.push({ name: shown, problem: `Only the first ${MAX_ALERTS} alerts are used.` });
      break;
    }
    const read = name ? readRule(name, given) : 'It has no name.';
    const problem = typeof read === 'string' ? read : names.has(name) ? 'Another alert has this name.' : undefined;
    // The first of a name keeps it even when it cannot be used, so changing an alert by name changes the one measured.
    names.add(name);
    if (problem) problems.push({ name: shown, problem });
    else rules.push(read as AlertRule);
  }
  return { rules, problems };
}

function readRule(name: string, given: Record<string, unknown>): AlertRule | string {
  const kind = ALERT_KINDS.find((known) => known === given.kind);
  if (!kind) return `The kind must be ${ALERT_KINDS.slice(0, -1).join(', ')}, or ${ALERT_KINDS.at(-1)}.`;
  const { windowSeconds = DEFAULT_WINDOW_SECONDS, source = '', search = '' } = given;
  let threshold: unknown = 0;
  let problem: string | undefined;
  if (kind !== 'silence') {
    threshold = given.threshold ?? THRESHOLDS[kind].fallback;
    problem = thresholdProblem(kind, threshold);
  }
  problem ??= windowProblem(windowSeconds) ?? sourceProblem(source) ?? searchProblem(search);
  if (problem) return problem;
  return {
    name,
    kind,
    threshold: threshold as number,
    windowSeconds: windowSeconds as number,
    ...((source as string).trim() ? { source: (source as string).trim() } : {}),
    ...((search as string).trim() ? { search: (search as string).trim() } : {}),
  };
}

/** Whether a rule watches the source with this id and name. */
export function alertSource(rule: AlertRule): (serverId?: string, server?: string) => boolean {
  const matches = sourceMatcher(rule.source);
  return (serverId, server) => !matches || matches(serverId) || matches(server);
}
