/**
 * Runtime errors by the line of code that raised them: each captured error
 * with a stack trace is keyed by its message and its top stack frames, so
 * the editor can mark the throwing line with how often and how recently it
 * failed. Counts are incremental and follow retention like log lenses.
 */
import { snapshotPlace, snapshotSummary } from './exception-snapshot';
import { extractExceptions, type SourceLocation } from './exceptions';
import { irregularSpace, normalizeMessage, templateQuery } from '../log-analysis';
import { fromSharedSession } from '../shared-session';
import type { LogEvent } from '../types';

export interface RuntimeError {
  key: string;
  /** The error's first line: `TypeError: Cannot read properties of undefined (reading 'card')`. */
  message: string;
  /** Stack frames outside dependencies and the runtime, innermost first; the host opens the first in the workspace. */
  frames: SourceLocation[];
  count: number;
  lastSeen?: number;
  /** The newest event, for Show in Logs. */
  lastId: number;
  /** A search for this error's events, when its message has enough literal text. */
  query?: string;
  /** A test that failed in CI: its name, which marks its line in a source file whose lines the CI did not give. */
  test?: string;
  /** Where a CI failure ran: `CI #4812 · build (ubuntu-latest)`. */
  ci?: string;
  /** The command a test failed in on this machine: `npm test`. */
  local?: string;
  /** The source of the run a local failure came from, so the command can be run again there. */
  serverId?: string;
  /** What a debugger's snapshot held where it was raised: `in charge(): order = {…}, total = 19.9`. */
  locals?: string;
}

// Frames in installed packages, the language runtime, or generated code are not where a fix goes.
const NOT_APP_CODE =
  /(?:^|[\\/])(?:node_modules|site-packages|dist-packages|vendor|\.cargo[\\/]registry|go[\\/]pkg[\\/]mod|rustc|jdk|\.m2|gems)[\\/]|^(?:node:|internal[\\/]|<|webpack-internal:)|^(?:\/usr\/lib|\/usr\/local\/lib|\/System\/)/;
const MAX_FRAMES = 5;

/** Whether a file is the program's own code, rather than an installed package, the runtime, or generated code. */
export function isAppFile(file: string): boolean {
  return !NOT_APP_CODE.test(file);
}
const MAX_ERRORS = 500;

/** The first line naming the error, from its exception block or its message. */
function headline(event: LogEvent, blockTitle: string | undefined): string {
  const fromBlock = blockTitle && blockTitle !== 'Exception' ? blockTitle : undefined;
  const text = fromBlock ?? event.message ?? event.raw ?? '';
  const line = text.split(/\r?\n/).find((part) => part.trim()) ?? '';
  return line.trim().slice(0, 300);
}

// Compiled test output, such as out-tests/cart.test.js: the source it came from is where the test is written.
const COMPILED = /^(?:out(?:-[\w-]+)?|dist|build|lib)\/(.+)\.[cm]?js$/;
const SOURCE_EXTENSIONS = ['ts', 'tsx', 'mts', 'js'];

/**
 * A failed test's place in the code: the file and line its runner gave, and the source of a compiled file. It failed
 * in CI when its event names a CI run or job, and otherwise in the local command its event names.
 */
export function testFailureFrames(
  event: LogEvent,
): { message: string; frames: SourceLocation[]; test: string; ci?: string; local?: string } | undefined {
  const fields = event.fields;
  if (fields?.kind !== 'test-failure' || typeof fields.test !== 'string' || typeof fields.file !== 'string')
    return undefined;
  const line = typeof fields.line === 'number' && fields.line > 0 ? fields.line : 0;
  const frames: SourceLocation[] = [];
  const compiled = COMPILED.exec(fields.file);
  // Line 0: the line is found by the test's name, as compiled lines are not the source's.
  if (compiled)
    for (const extension of SOURCE_EXTENSIONS)
      frames.push({ file: `src/${compiled[1]}.${extension}`, line: 0, column: 0 });
  else frames.push({ file: fields.file, line, column: 0 });
  const message = `✕ ${fields.test}`;
  if (fields.scope === 'local' && typeof fields.command === 'string')
    return { message, frames, test: fields.test, local: fields.command };
  const run = typeof fields.run === 'number' ? ` #${fields.run}` : '';
  const ci = `CI${run}${typeof fields.job === 'string' ? ` · ${fields.job}` : ''}`;
  return { message, frames, test: fields.test, ci };
}

/** The app-code frames of an error event's stack, innermost first, or none for an event without one. */
export function appFrames(event: LogEvent): { message: string; frames: SourceLocation[] } | undefined {
  if (event.level !== 'error' && event.level !== 'fatal') return undefined;
  const blocks = extractExceptions(event);
  if (!blocks.length) return undefined;
  const frames: SourceLocation[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    for (const line of block.lines) {
      const source = line.source;
      if (!source || NOT_APP_CODE.test(source.file)) continue;
      const id = `${source.file}:${source.line}`;
      if (seen.has(id)) continue;
      seen.add(id);
      frames.push(source);
      if (frames.length >= MAX_FRAMES) break;
    }
    // The first block is the error itself; causes only help when it has no app frames.
    if (frames.length) break;
  }
  if (!frames.length) return undefined;
  return { message: headline(event, blocks[0].title), frames };
}

interface Counted {
  id: number;
  key: string;
}

export class RuntimeErrorTracker {
  readonly errors = new Map<string, RuntimeError>();
  watermark = 0;
  /** Changes whenever an error is added, counted, or dropped. */
  revision = 0;
  private counted: Counted[] = [];
  private head = 0;
  // The newest exception snapshot at each place, by file name and line, for the errors raised there.
  private readonly snapshots = new Map<string, string>();

  reset(watermark = 0): void {
    this.errors.clear();
    this.watermark = watermark;
    this.counted = [];
    this.head = 0;
    this.snapshots.clear();
    this.revision++;
  }

  /** Count events in id order; returns whether anything changed. */
  process(events: Iterable<LogEvent>): boolean {
    let changed = false;
    for (const event of events) {
      if (event.id <= this.watermark) continue;
      this.watermark = event.id;
      // A teammate's error is not one this code raised here, and its command is not one to run again.
      if (fromSharedSession(event)) continue;
      if (event.fields?.kind === 'exception-snapshot') {
        changed = this.snapshot(event) || changed;
        continue;
      }
      const failure = testFailureFrames(event);
      const found = failure ?? appFrames(event);
      if (!found) continue;
      const top = found.frames[0];
      // A failed test is one mark however many runs and jobs it failed in.
      // A test failing on this machine is marked apart from the same test failing in CI, which a local pass does not fix.
      const key = failure
        ? `test\0${failure.local === undefined ? '' : 'local'}\0${top.file}\0${failure.test}`
        : `${normalizeMessage(found.message)}\0${top.file}:${top.line}`;
      let error = this.errors.get(key);
      if (!error) {
        if (this.errors.size >= MAX_ERRORS) continue;
        error = {
          key,
          message: found.message,
          frames: found.frames,
          count: 0,
          lastId: event.id,
          query: failure
            ? `kind:test-failure test:${JSON.stringify(failure.test)}`
            : templateQuery(normalizeMessage(found.message), irregularSpace(found.message)),
          ...(failure ? { test: failure.test } : {}),
          ...(failure?.ci ? { ci: failure.ci } : {}),
        };
        this.errors.set(key, error);
      }
      error.count++;
      error.lastId = event.id;
      // A later occurrence spaced apart from the first: the search allows any whitespace from then on.
      if (!failure && error.count > 1 && irregularSpace(found.message))
        error.query = templateQuery(normalizeMessage(found.message), true);
      const locals = failure ? undefined : this.snapshots.get(snapshotPlace(top.file, top.line));
      if (locals) error.locals = locals;
      if (failure?.ci) error.ci = failure.ci;
      if (failure?.local) {
        error.local = failure.local;
        if (event.serverId) error.serverId = event.serverId;
      }
      if (event.timestampMs !== undefined) error.lastSeen = Math.max(error.lastSeen ?? 0, event.timestampMs);
      this.counted.push({ id: event.id, key });
      changed = true;
    }
    if (changed) this.revision++;
    return changed;
  }

  /** Keep what a snapshot event held for the errors raised at its place, those seen already and those to come. */
  private snapshot(event: LogEvent): boolean {
    let summary: ReturnType<typeof snapshotSummary>;
    try {
      summary = snapshotSummary(event.raw ? JSON.parse(event.raw) : undefined);
    } catch {
      return false;
    }
    if (!summary) return false;
    this.snapshots.delete(summary.place);
    this.snapshots.set(summary.place, summary.text);
    if (this.snapshots.size > MAX_ERRORS) this.snapshots.delete(this.snapshots.keys().next().value!);
    let changed = false;
    for (const error of this.errors.values()) {
      const top = error.frames[0];
      if (error.test || !top || snapshotPlace(top.file, top.line) !== summary.place) continue;
      error.locals = summary.text;
      changed = true;
    }
    if (changed) this.revision++;
    return changed;
  }

  /** Stop counting events older than `oldestId`; returns whether anything changed. */
  evict(oldestId: number): boolean {
    let changed = false;
    while (this.head < this.counted.length && this.counted[this.head].id < oldestId) {
      const { key } = this.counted[this.head++];
      const error = this.errors.get(key);
      if (!error) continue;
      changed = true;
      if (!--error.count) this.errors.delete(key);
    }
    if (this.head > 1024 && this.head * 2 > this.counted.length) {
      this.counted = this.counted.slice(this.head);
      this.head = 0;
    }
    if (changed) this.revision++;
    return changed;
  }

  /** Errors newest first, at most `limit`. */
  list(limit = MAX_ERRORS): RuntimeError[] {
    return [...this.errors.values()].sort((a, b) => b.lastId - a.lastId).slice(0, limit);
  }
}

/** What a marked line says: `TypeError: … · 14× · 2s ago`. */
export function runtimeErrorText(error: RuntimeError, now: number, limit = 120): string {
  const message = error.message.length > limit ? `${error.message.slice(0, limit - 1)}…` : error.message;
  // A failed test says where it failed, and how often only when it failed more than once.
  const where = error.ci ? `failed in ${error.ci}` : error.local !== undefined ? `failed locally · ${error.local}` : '';
  const parts = where
    ? [message, where, ...(error.count > 1 ? [`${error.count.toLocaleString()}×`] : [])]
    : [message, `${error.count.toLocaleString()}×`];
  if (error.lastSeen !== undefined) parts.push(ago(now - error.lastSeen));
  return parts.join(' · ');
}

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
