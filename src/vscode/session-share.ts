import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import * as vscode from 'vscode';
import type { Ingestion } from '../capture/ingestion';
import type { RuntimeState } from '../capture/runtime-state';
import type { SessionRegistry } from '../capture/session-registry';
import { plural } from '../core/counts';
import type { LogStore } from '../core/log-store';
import type { SpanStore } from '../core/otel/traces';
import { parseQuery, queryError } from '../core/query/query';
import type { RedactionOptions } from '../core/redaction';
import type { Settings } from '../core/settings';
import { SHARED_LABEL, sharedPrefixOf, sharedSessionPrefix } from '../core/shared-session';
import { zoneOption } from '../core/time-zone';
import type { LogEvent, SessionSummary } from '../core/types';
import { writeExportFile } from '../storage/export-file';
import type { ExportRequest } from '../transfer/log-export';
import { planSession, SessionCleaner, sessionChunks, type SessionPlan } from '../transfer/session-export';
import { SESSION_EXTENSION, type SessionHeader, type SessionRun } from '../transfer/session-file';
import { READ_LIMITS, SessionReader } from '../transfer/session-import';

export interface SessionHost {
  readonly store: LogStore;
  readonly config: Settings;
  readonly ingestion: Ingestion;
  readonly state: RuntimeState;
  readonly registry: SessionRegistry;
  readonly spans: SpanStore;
  /** Apply a search in the Logs panel, to one source when there is only one. */
  search(query: string, sourceId?: string): Promise<void>;
}

const NAMES_SHOWN = 6;
const SHOW_SEARCH = 'Show Its Search';

/** Whether a file is a session, by its extension. */
export function isSessionFile(uri: { fsPath: string }): boolean {
  return path.extname(uri.fsPath).toLowerCase() === `.${SESSION_EXTENSION}`;
}

function when(ms: number, timezone: string): string {
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'medium' };
  try {
    return new Date(ms).toLocaleString([], { ...options, ...zoneOption(timezone) });
  } catch {
    return new Date(ms).toLocaleString([], options);
  }
}

function names(all: readonly string[]): string {
  const distinct = [...new Set(all)];
  const more = distinct.length - NAMES_SHOWN;
  return distinct.slice(0, NAMES_SHOWN).join(', ') + (more > 0 ? `, and ${more} more` : '');
}

/** What the person reads before a session is saved. */
export function describePlan({ header, prompts }: SessionPlan, timezone: string): string {
  const { counts, omitted, search } = header;
  const left = [
    omitted.events ? `the oldest ${plural(omitted.events, 'event')}` : '',
    omitted.spans ? plural(omitted.spans, 'span') : '',
  ].filter(Boolean);
  const times =
    header.from === undefined
      ? undefined
      : `Times: ${when(header.from, timezone)} to ${when(header.to ?? header.from, timezone)}`;
  return [
    `Sources: ${names(header.sources.map((source) => source.name))}`,
    times,
    counts.spans
      ? `Traces: ${plural(counts.spans, 'span')}${prompts ? ', with the prompts and replies of AI calls' : ''}`
      : undefined,
    search?.query ? `Search: ${search.query}` : undefined,
    left.length ? `Left out for size: ${left.join(' and ')}` : undefined,
    '',
    `${header.redacted ? `${plural(header.redacted, 'value was', 'values were')} redacted` : 'Nothing was found to redact'}. Redaction finds secrets by their names and shapes and cannot promise to find them all, so check these logs for anything a teammate should not see.`,
    '',
    'Paths in this workspace are written from its folder, and home folders as ~. The file is saved where you choose. Nothing is uploaded.',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

/** Saves what the Logs panel shows as one `.logline` file, and opens the ones teammates send. */
export class SessionShare {
  /** Told that a session was saved, for usage counts. */
  saved?: () => void;

  constructor(private readonly host: SessionHost) {}

  /** The folders whose paths are rewritten, each also with its links resolved, as tools print either. */
  private async folders() {
    const both = async (folders: readonly string[]) => {
      const real = await Promise.all(folders.map((folder) => realpath(folder).catch(() => folder)));
      return [...folders, ...real];
    };
    const workspace = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    return { workspace: await both(workspace), home: await both([homedir()]) };
  }

  /** Save the events of a filter; resolves whether a file was written. */
  async save(request: ExportRequest, redaction: RedactionOptions): Promise<boolean> {
    const { store, registry, spans, config } = this.host;
    const cleaner = new SessionCleaner(redaction, await this.folders());
    const events = store.exportEvents(request);
    if (!events.length) {
      void vscode.window.showInformationMessage('There are no logs here to share. Change the search or the source.');
      return false;
    }
    const manifest = vscode.extensions?.getExtension?.('surjeetbanga.logline')?.packageJSON as
      { version?: string } | undefined;
    const plan = await this.progress('Preparing the session', (cancelled) =>
      planSession(
        {
          events,
          run: (id) => registry.records.get(id),
          spans: (traceId) => spans.trace(traceId),
          search: searchOf(request),
          app: manifest?.version ?? 'unknown',
          madeAt: new Date(),
        },
        cleaner,
        cancelled,
      ),
    );
    if (!plan) return false;
    const answer = await vscode.window.showInformationMessage(
      `Save ${plural(plan.header.counts.events, 'event')} as a session for a teammate?`,
      { modal: true, detail: describePlan(plan, config.get('timezone', 'local')) },
      'Save…',
    );
    if (answer !== 'Save…') return false;
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const uri = await vscode.window.showSaveDialog({
      ...(folder ? { defaultUri: vscode.Uri.file(path.join(folder, `session.${SESSION_EXTENSION}`)) } : {}),
      filters: { 'Logline session': [SESSION_EXTENSION] },
      saveLabel: 'Save session',
    });
    if (!uri) return false;
    const written = await this.progress('Saving the session', async (cancelled) => {
      await writeExportFile(
        uri.scheme === 'file' ? uri.fsPath : undefined,
        sessionChunks(plan, cleaner, cancelled),
        cancelled,
        (bytes) => vscode.workspace.fs.writeFile(uri, bytes),
      );
      return true;
    });
    if (!written) return false;
    this.saved?.();
    void vscode.window.showInformationMessage(
      `Saved ${plural(plan.header.counts.events, 'event')} to ${path.basename(uri.path)}. A teammate opens it with Import logs….`,
    );
    return true;
  }

  /** Run a step the person can cancel; nothing once they did. */
  private progress<T>(title: string, run: (cancelled: () => boolean) => Promise<T>): Thenable<T | undefined> {
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      async (_progress, token) => {
        const cancelled = () => token.isCancellationRequested;
        if (cancelled()) return undefined;
        try {
          return await run(cancelled);
        } catch (error) {
          if (cancelled()) return undefined;
          throw error;
        }
      },
    );
  }

  /** Read a session file into sources and runs of its own; resolves how many events it brought. */
  async open(name: string, chunks: AsyncIterable<Uint8Array>): Promise<number> {
    const { store, ingestion, spans, state, registry, config } = this.host;
    const prefix = sharedSessionPrefix(randomBytes(6).toString('hex'));
    const reader = new SessionReader({
      ...READ_LIMITS,
      line: config.get('maxLineLength', READ_LIMITS.line),
    });
    // The new ids of the errors a later crash may be tied to.
    const errors = new Map<number, number>();
    const known = new Map<string, SessionRun>();
    const sources = new Map<string, string>();
    let events = 0;
    let present = 0;
    let pending = 0;
    try {
      for await (const record of reader.read(chunks)) {
        if (record.kind === 'header')
          for (const run of record.header.runs) known.set(`${run.serverId}\0${run.id}`, run);
        else if (record.kind === 'event') {
          const { event } = record;
          const run = known.get(`${event.serverId}\0${event.sessionId}`);
          const { id: before } = event;
          event.serverId = prefix + event.serverId;
          event.server = SHARED_LABEL + event.server;
          event.sessionId = prefix + (event.sessionId ?? 'logs');
          if (event.attachedTo !== undefined) event.attachedTo = errors.get(event.attachedTo);
          if (event.attachedTo === undefined) delete event.attachedTo;
          const id = ingestion.addShared(event);
          if (event.level === 'error' || event.level === 'fatal') errors.set(before, id);
          sources.set(event.serverId, event.server);
          if (!registry.records.has(event.sessionId))
            registry.records.set(event.sessionId, this.record(event, run, name, reader.header!));
          events++;
        } else {
          const { span } = record;
          const here = spans.trace(span.traceId);
          // A trace this window already has, such as from a session opened twice, is left as it is.
          if (here.length && sharedPrefixOf(here[0].sessionId) !== prefix) present++;
          else spans.add({ ...span, sessionId: prefix + (span.sessionId ?? 'logs') });
        }
        if (++pending >= 500) {
          pending = 0;
          state.notify();
          await yieldToHost();
        }
      }
    } finally {
      if (events) state.status = `Opened ${plural(events, 'event')} from a shared session`;
      state.notify();
    }
    const retained = [...sources.keys()].reduce((sum, id) => sum + store.serverEventCount(id), 0);
    this.opened(name, reader, { events, retained, present, sources: [...sources.keys()] });
    return events;
  }

  /** A run as the Sources rail lists it: its own name, start, and result, marked as shared. */
  private record(event: LogEvent, run: SessionRun | undefined, file: string, header: SessionHeader): SessionSummary {
    const ended = run?.status === 'failed' ? 'failed' : 'exited';
    const result =
      run?.status === 'running' || run?.status === 'stopping'
        ? 'running when saved'
        : run?.exitReason || (run?.exitCode ? `exited ${run.exitCode}` : ended);
    const made = Date.parse(header.madeAt);
    const facts: [string, string | undefined][] = [
      ['Shared in', file],
      ['Saved', Number.isNaN(made) ? undefined : when(made, this.host.config.get('timezone', 'local'))],
      ['Captured as', run?.kind],
      // Shown, never used: nothing here runs in a folder a file names.
      ['Ran in', run?.cwd],
    ];
    return {
      id: event.sessionId!,
      serverId: event.serverId!,
      server: event.server!,
      status: ended,
      startedAt: run?.startedAt ?? event.timestampMs ?? 0,
      ...(run?.endedAt === undefined ? {} : { endedAt: run.endedAt }),
      events: 0,
      sourceKind: 'import',
      owned: false,
      canStop: false,
      captureComplete: true,
      command: run?.name ?? event.server,
      detail: `shared · ${result}`,
      tooltip: facts.flatMap(([label, value]) => (value ? `${label}\t${value}` : [])).join('\n'),
    };
  }

  /** Say what came in, what did not, and offer the search it was saved with. */
  private opened(
    file: string,
    reader: SessionReader,
    { events, retained, present, sources }: { events: number; retained: number; present: number; sources: string[] },
  ): void {
    const { omitted, search } = reader.header!;
    const missing = [
      reader.cut === 'damaged' ? 'The file is cut short or damaged, so what follows is missing.' : '',
      reader.cut === 'limit' ? 'It holds more than Logline reads of one file, so the rest was left out.' : '',
      reader.skipped ? `${plural(reader.skipped, 'record')} could not be read.` : '',
      retained < events
        ? `Only the newest ${plural(retained, 'event')} fit in this window (logline.maxEvents, logline.maxMemoryMb).`
        : '',
    ].filter(Boolean);
    const notes = [
      omitted.events ? `${plural(omitted.events, 'older event')} had been left out for size when it was saved.` : '',
      omitted.spans ? `${plural(omitted.spans, 'span')} had been left out for size when it was saved.` : '',
      present ? `${plural(present, 'span')} of traces already in this window were left as they are.` : '',
    ].filter(Boolean);
    const levels = search?.levels ? ` and the levels ${search.levels.join(', ') || 'none'}` : '';
    const query = search?.query && !queryError(search.query) ? search.query : undefined;
    // `last:5m` and `changed:true` ask about the moment and the checkout of whoever searches, so here they would differ.
    const own =
      query &&
      parseQuery(query)
        .flat()
        .some((token) => token.canonical === 'last' || token.changed !== undefined);
    const offer = query
      ? `It was saved with the search ${query.length > 200 ? `${query.slice(0, 200)}…` : query}${levels}, which is not applied here${own ? ', as it depends on when and where it is run' : ''}.`
      : '';
    const text = [
      `Opened ${plural(events, 'event')} from ${plural(sources.length, 'source')} in ${file}.`,
      ...missing,
      ...notes,
      offer,
    ]
      .filter(Boolean)
      .join(' ');
    const buttons = query && events && !own ? [SHOW_SEARCH] : [];
    const shown = missing.length
      ? vscode.window.showWarningMessage(text, ...buttons)
      : vscode.window.showInformationMessage(text, ...buttons);
    void shown.then((action) => {
      if (action === SHOW_SEARCH && query) void this.host.search(query, sources.length === 1 ? sources[0] : undefined);
    });
  }
}

function searchOf(request: ExportRequest): SessionHeader['search'] {
  const query = request.query?.trim();
  return {
    ...(query ? { query } : {}),
    ...(request.levels ? { levels: request.levels } : {}),
    ...(request.serverId ? { source: request.serverId } : {}),
    ...(request.sessionId ? { run: request.sessionId } : {}),
  };
}
