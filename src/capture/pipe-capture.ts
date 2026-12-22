import { randomBytes } from 'node:crypto';
import type { ContainerTag } from '../core/container-prefix';
import type { Settings } from '../core/settings';
import { stripAnsi } from '../core/log-event';
import type { SessionSummary } from '../core/types';
import type { Ingestion } from './ingestion';
import { LinePipeline, linePipelineOptions } from './line-pipeline';
import { LineReader } from './line-reader';
import type { RuntimeState } from './runtime-state';
import type { SessionRegistry } from './session-registry';

const MAX_NAME = 80;
const MAX_PATH = 1000;
/** What a run is called when its command sent no name that can be shown. */
const UNNAMED = 'Command line';

/**
 * How a run ended: what the command said (`ended`, `interrupted`, `output_closed`), or that it went away without a
 * word (`lost`), was stopped in Logline (`stopped`), or outlived the window (`closed`).
 */
export type PipeRunEnd = 'ended' | 'interrupted' | 'output_closed' | 'lost' | 'stopped' | 'closed';

const END_TEXT: Record<PipeRunEnd, string> = {
  ended: 'output ended',
  interrupted: 'interrupted',
  output_closed: 'its reader closed',
  lost: 'connection lost',
  stopped: 'stopped in Logline',
  closed: 'window closed',
};

export interface PipeSource {
  /** What the command called the source. It comes from outside the editor, so it is cleaned and cut. */
  name: string;
  cwd?: string;
}

/** One invocation of the `logline` command, as its connection feeds it. */
export interface PipeRun {
  readonly id: string;
  /** Take output; returns how many lines it completed. */
  write(chunk: Buffer): number;
  /** The command left out this many lines here. */
  dropped(lines: number): void;
  end(how: PipeRunEnd): void;
}

/** A name fit to show: one line, without escape sequences or characters that hide or reorder text. */
export function pipeName(value: string): string {
  const name = stripAnsi(value.slice(0, 1000)).replace(/\s+/g, ' ').replace(/\p{C}/gu, '').trim();
  return Array.from(name).slice(0, MAX_NAME).join('').trim() || UNNAMED;
}

/** The source of a name. `::` would make it look like a container of another source. */
export function pipeSourceId(name: string): string {
  return `pipe:${name.replace(/:{2,}/g, ':')}`;
}

/**
 * Output piped into the `logline` command, each invocation a run of the source it names. The command's own program
 * is not Logline's: its exit code is unknown, a run cannot be started again, and stopping one only stops listening.
 */
export class PipeCapture {
  private readonly runs = new Map<string, { record: SessionSummary; run: PipeRun; stopped: () => void }>();

  constructor(
    private readonly config: Settings,
    private readonly registry: SessionRegistry,
    private readonly ingestion: Ingestion,
    private readonly state: RuntimeState,
  ) {}

  get active(): number {
    return this.runs.size;
  }

  /** Start a run; `stopped` is called when it is stopped from Logline rather than by its command. */
  open(source: PipeSource, stopped: () => void): PipeRun {
    const server = pipeName(source.name);
    const serverId = pipeSourceId(server);
    const record: SessionSummary = {
      id: randomBytes(8).toString('hex'),
      serverId,
      server,
      status: 'running',
      startedAt: Date.now(),
      events: 0,
      // A process, though not Logline's: `owned` with a command would let Logline run it again.
      sourceKind: 'process',
      owned: false,
      canStop: true,
      captureComplete: false,
      captureStatus: 'streaming',
      ...(source.cwd ? { cwd: source.cwd.replace(/\p{C}/gu, '').slice(0, MAX_PATH) } : {}),
    };
    const limit = this.config.get('maxLineLength', 65536);
    let ended = false;
    let lines = 0;
    let dropped = 0;
    const joiner = new LinePipeline(
      (line, truncated, container?: ContainerTag) => {
        const event = this.ingestion.accept(line, 'pipe', {
          serverId,
          server,
          sessionId: record.id,
          truncated,
          persist: true,
          container,
        });
        if (!event) return;
        record.events++;
        this.state.notify();
      },
      linePipelineOptions(this.config, limit),
    );
    const reader = new LineReader((line, truncated) => {
      lines++;
      joiner.write(line, truncated);
    }, limit);
    const run: PipeRun = {
      id: record.id,
      write: (chunk) => {
        if (ended) return 0;
        const before = lines;
        reader.write(chunk);
        return lines - before;
      },
      dropped: (count) => {
        if (ended || !count) return;
        dropped += count;
        // The line being read lost its end, and what follows is not part of a trace held before the gap.
        if (reader.pending) reader.truncated = true;
        reader.end();
        joiner.flush();
        record.captureReason = `${amount(dropped)} left out because the window could not keep up.`;
        this.state.notify();
      },
      end: (how) => {
        if (ended) return;
        reader.end();
        joiner.end();
        ended = true;
        this.runs.delete(record.id);
        record.status = 'exited';
        record.endedAt = Date.now();
        record.exitReason = END_TEXT[how] + (dropped ? `, ${amount(dropped)} left out` : '');
        record.captureComplete = how === 'ended' && !dropped;
        record.captureStatus = record.captureComplete ? 'complete' : 'interrupted';
        this.state.status = `${server}: ${record.exitReason}`;
        this.registry.pruneSessionRegistry();
        this.state.notify();
      },
    };
    this.registry.records.set(record.id, record);
    this.runs.set(record.id, { record, run, stopped });
    this.state.status = `Receiving ${server}`;
    this.state.notify();
    return run;
  }

  stop(): void {
    this.stopWhere(() => true);
  }
  stopServer(serverId: string): void {
    this.stopWhere((record) => record.serverId === serverId);
  }
  stopSessionById(id: string): void {
    this.stopWhere((record) => record.id === id);
  }
  private stopWhere(chosen: (record: SessionSummary) => boolean): void {
    for (const { record, run, stopped } of this.runs.values()) {
      if (!chosen(record)) continue;
      run.end('stopped');
      stopped();
    }
  }
  /** End every run as the window closes, keeping what was held of its last lines. */
  dispose(): void {
    for (const { run } of this.runs.values()) run.end('closed');
  }
}

function amount(lines: number): string {
  return `${lines.toLocaleString()} line${lines === 1 ? '' : 's'}`;
}
