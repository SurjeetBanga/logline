// A connection's last hour as the Connections tab draws it: how many logs and
// errors Logline holds for each minute, and which minutes it never read. The
// same logs can be held twice, by two searches of the same hour, so each minute
// is counted from one read only.

import type { LogEvent } from '../types';

export const ACTIVITY_MINUTES = 60;
export const MINUTE_MS = 60_000;
/** The most logs of one minute, and failed jobs, the tab lists. */
export const MINUTE_LOGS = 50;
export const JOB_LIST = 20;

/** The time one search or tail read, and the run its logs are in. */
export interface ReadSpan {
  sessionId: string;
  fromMs: number;
  toMs: number;
  /** What it searched for, when not every log. */
  filter?: string;
  /** How many logs it kept: fewer held now means its oldest ones were dropped to make room. */
  kept: number;
}

/** Logs and errors in a minute, or null when Logline has not read that minute. */
export type Minute = readonly [logs: number, errors: number] | null;

/** A failed CI job, from the lines of its log. */
export interface FailedJob {
  atMs: number;
  name: string;
  message: string;
}

export interface MinuteActivity {
  /** When the first of the minutes starts. */
  fromMs: number;
  minutes: Minute[];
  /** The filter of the read most minutes come from, when that was not every log. */
  filter?: string;
}

const isError = (event: LogEvent) => event.level === 'error' || event.level === 'fatal';

/** The time of the first of the minutes that end with the one `now` is in. */
export const firstMinute = (now: number): number => (Math.floor(now / MINUTE_MS) - ACTIVITY_MINUTES + 1) * MINUTE_MS;

/** The spans as far back as their logs are still held; a read whose logs were all dropped or cleared is left out. */
export function heldSpans(events: readonly LogEvent[], spans: readonly ReadSpan[]): ReadSpan[] {
  const held = new Map<string, { count: number; oldest: number }>();
  for (const { sessionId, timestampMs } of events) {
    if (!sessionId) continue;
    const run = held.get(sessionId) ?? { count: 0, oldest: Infinity };
    run.count++;
    if (timestampMs !== undefined && timestampMs < run.oldest) run.oldest = timestampMs;
    held.set(sessionId, run);
  }
  return spans.flatMap((span) => {
    const run = held.get(span.sessionId);
    if (!span.kept || (run && run.count >= span.kept)) return [span];
    return run && Number.isFinite(run.oldest) ? [{ ...span, fromMs: Math.max(span.fromMs, run.oldest) }] : [];
  });
}

/** The read a minute is counted from: one of every log before a filtered one, a whole minute before a part, then the newest. */
function readOf(spans: readonly ReadSpan[], fromMs: number, now: number): ReadSpan | undefined {
  const toMs = Math.min(fromMs + MINUTE_MS, now);
  let best: ReadSpan | undefined;
  let bestRank = -1;
  for (const span of spans) {
    if (span.toMs <= fromMs || span.fromMs >= fromMs + MINUTE_MS) continue;
    const rank = (span.filter === undefined ? 2 : 0) + (span.fromMs <= fromMs && span.toMs >= toMs ? 1 : 0);
    // Spans are in the order they were read, so an equal one is newer.
    if (rank >= bestRank) [best, bestRank] = [span, rank];
  }
  return best;
}

/** The logs and errors of each of the last 60 minutes, from a connection's events and what was read of it. */
export function minuteActivity(events: readonly LogEvent[], spans: readonly ReadSpan[], now: number): MinuteActivity {
  const fromMs = firstMinute(now);
  const usable = heldSpans(events, spans);
  const reads = Array.from({ length: ACTIVITY_MINUTES }, (_, index) => readOf(usable, fromMs + index * MINUTE_MS, now));
  const minutes = reads.map((read) => (read ? ([0, 0] as [number, number]) : null));
  if (reads.some(Boolean))
    for (const event of events) {
      const index = Math.floor(((event.timestampMs ?? 0) - fromMs) / MINUTE_MS);
      const minute = minutes[index];
      if (!minute || reads[index]!.sessionId !== event.sessionId) continue;
      minute[0]++;
      if (isError(event)) minute[1]++;
    }
  const filtered = reads.filter((read) => read?.filter !== undefined);
  return {
    fromMs,
    minutes,
    ...(filtered.length * 2 > reads.filter(Boolean).length ? { filter: filtered.at(-1)!.filter } : {}),
  };
}

/** The logs of one minute, newest first, and the run they are in, to show the same ones in the Logs tab. */
export function minuteLogs(
  events: readonly LogEvent[],
  spans: readonly ReadSpan[],
  fromMs: number,
  now: number,
): { sessionId?: string; total: number; logs: LogEvent[] } {
  const read = readOf(heldSpans(events, spans), fromMs, now);
  if (!read) return { total: 0, logs: [] };
  const logs = events.filter(
    ({ sessionId, timestampMs = 0 }) =>
      sessionId === read.sessionId && timestampMs >= fromMs && timestampMs < fromMs + MINUTE_MS,
  );
  // Stable, so logs of one millisecond stay in the order they were read.
  const newest = logs.reverse().sort((a, b) => b.timestampMs! - a.timestampMs!);
  return { sessionId: read.sessionId, total: logs.length, logs: newest.slice(0, MINUTE_LOGS) };
}

/** The failed jobs of a CI connection, newest first: each one's last error, or its last line when none is marked. */
export function failedJobs(events: readonly LogEvent[]): FailedJob[] {
  const jobs = new Map<string, FailedJob & { error: boolean }>();
  for (const event of events) {
    const { job, run } = event.fields ?? {};
    if (job === undefined || event.timestampMs === undefined) continue;
    const key = `${run}\0${job}`;
    const error = isError(event);
    const known = jobs.get(key) ?? { atMs: 0, name: `${job}, run ${run}`, message: '', error: false };
    known.atMs = Math.max(known.atMs, event.timestampMs);
    if (error || !known.error) Object.assign(known, { message: event.message ?? '', error });
    jobs.set(key, known);
  }
  return [...jobs.values()]
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, JOB_LIST)
    .map(({ atMs, name, message }) => ({ atMs, name, message }));
}
