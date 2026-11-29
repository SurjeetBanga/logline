import { fork, spawn, type ChildProcess } from 'node:child_process';
import { isBuiltin } from 'node:module';
import * as path from 'node:path';
import type { SqlValue } from '../../core/query/remote-query';
import { timedOut, type QueryOptions, type Row, type SqlDriver } from './types';
const cancelled = () => new Error('The query was cancelled.');

interface Pending {
  sql: string;
  params: SqlValue[];
  resolve(rows: Row[]): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  /** Removes the abort listener. */
  release(): void;
}

/**
 * Runs queries with the editor runtime's built-in SQLite in a child process.
 * A query that times out or is cancelled ends the process; the queries
 * waiting behind it run in a new one. An idle process ends after a minute.
 */
export class SqliteProcessDriver implements SqlDriver {
  readonly dialect = 'sqlite';
  private child?: ChildProcess;
  private readonly pending = new Map<number, Pending>();
  private next = 0;
  private idle?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly file: string,
    private readonly runtime = process.execPath,
    private readonly idleMs = 60000,
  ) {}

  query(sql: string, params: SqlValue[], options: QueryOptions): Promise<Row[]> {
    if (options.signal?.aborted) return Promise.reject(cancelled());
    clearTimeout(this.idle);
    const child = this.start();
    const id = ++this.next;
    return new Promise<Row[]>((resolve, reject) => {
      const timer = setTimeout(() => this.cancel(id, timedOut(options.timeoutMs)), options.timeoutMs);
      const abort = () => this.cancel(id, cancelled());
      options.signal?.addEventListener('abort', abort, { once: true });
      const release = () => options.signal?.removeEventListener('abort', abort);
      this.pending.set(id, { sql, params, resolve, reject, timer, release });
      child.send({ id, sql, params });
    });
  }

  close(): Promise<void> {
    this.stop(new Error('The connection was closed.'));
    return Promise.resolve();
  }

  private start(): ChildProcess {
    if (this.child) return this.child;
    // The extension host's runtime is Electron; ELECTRON_RUN_AS_NODE runs it as Node.js.
    const child = fork(path.join(__dirname, 'sqlite-child.js'), [this.file], {
      execPath: this.runtime,
      execArgv: [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child.unref();
    child.channel?.unref();
    child.on('message', (message: { id: number; rows?: Row[]; error?: string }) => {
      const pending = this.settle(message.id);
      if (!pending) return;
      if (message.rows) pending.resolve(message.rows);
      else pending.reject(new Error(message.error ?? 'The query failed.'));
      if (!this.pending.size) {
        this.idle = setTimeout(() => this.stop(new Error('The connection was idle.')), this.idleMs);
        this.idle.unref?.();
      }
    });
    const failed = (error: Error) => {
      if (this.child === child) this.stop(error);
    };
    child.on('error', failed);
    child.on('exit', (code, signal) => failed(new Error(`The SQLite process stopped (${signal ?? `code ${code}`}).`)));
    return (this.child = child);
  }

  private settle(id: number): Pending | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.release();
    return pending;
  }

  /**
   * Fail one query. The process runs queries one at a time and cannot drop
   * one midway, so it ends, and the queries waiting behind it are sent to a new one.
   */
  private cancel(id: number, error: Error): void {
    const pending = this.settle(id);
    if (!pending) return;
    pending.reject(error);
    const child = this.child;
    this.child = undefined;
    child?.kill('SIGKILL');
    if (!this.pending.size) return;
    const next = this.start();
    for (const [waiting, { sql, params }] of this.pending) next.send({ id: waiting, sql, params });
  }

  /** End the current process and fail what it was running. */
  private stop(error: Error): void {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = undefined;
    // Copy: settle deletes from this.pending.
    for (const id of Array.from(this.pending.keys())) this.settle(id)?.reject(error);
    child?.kill('SIGKILL');
  }
}

/**
 * Whether sqlite3 would end a statement inside `sql`: a line, outside any
 * quote or block comment, holding / or GO and then only whitespace and
 * comments. An unclosed block comment after it is counted too, to be safe.
 */
export function endsStatementEarly(sql: string): boolean {
  // What closes the quote or comment the scan is in, if any.
  let closer = '';
  let lineStart = true;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (closer) {
      if (sql.startsWith(closer, i)) {
        i += closer.length - 1;
        closer = '';
      } else if (closer === '\n' && (c === '\r' || c === '\n')) closer = '';
      if (!closer) lineStart = c === '\n' || c === '\r';
      continue;
    }
    if (lineStart && terminatorAt(sql, i)) return true;
    lineStart = c === '\n' || c === '\r';
    if (c === "'" || c === '"' || c === '`') closer = c;
    else if (c === '[') closer = ']';
    else if (c === '-' && sql[i + 1] === '-') closer = '\n';
    else if (c === '/' && sql[i + 1] === '*') {
      closer = '*/';
      i++;
    }
  }
  return false;
}

/** Whether the line from `start` is a terminator: / or GO, then only whitespace and comments. */
function terminatorAt(sql: string, start: number): boolean {
  const end = sql.slice(start).search(/[\r\n]/);
  const line = end < 0 ? sql.slice(start) : sql.slice(start, start + end);
  const rest = /^[^\S\r\n]*(?:\/|go)(.*)$/is.exec(line)?.[1];
  if (rest === undefined) return false;
  return onlyComments(rest);
}

/**
 * Whether the rest of a line holds only whitespace and comments. Scanned rather than matched with a
 * regular expression, which can backtrack exponentially on many comment closers and openers in a row.
 */
function onlyComments(rest: string): boolean {
  for (let i = 0; i < rest.length;) {
    if (/\s/.test(rest[i])) i++;
    else if (rest.startsWith('--', i)) return true;
    else if (rest.startsWith('/*', i)) {
      const end = rest.indexOf('*/', i + 2);
      // A block comment may run onto later lines; sqlite3 then reads on, so count it as a terminator.
      if (end < 0) return true;
      i = end + 2;
    } else return false;
  }
  return true;
}

/** An SQL literal for a parameter value. */
function literal(value: SqlValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Runs queries with the `sqlite3` command, for editor runtimes without
 * built-in SQLite. Each query is one read-only process.
 */
export class SqliteCliDriver implements SqlDriver {
  readonly dialect = 'sqlite';
  private readonly running = new Set<ChildProcess>();

  constructor(
    private readonly file: string,
    private readonly command = 'sqlite3',
  ) {}

  async query(sql: string, params: SqlValue[], options: QueryOptions): Promise<Row[]> {
    // The shell also ends a statement at a line holding only / or go, and then
    // runs the next line starting with a dot as a dot-command.
    if (endsStatementEarly(sql))
      throw new Error('A line holding only / or GO ends a statement in sqlite3, so it cannot run here.');
    try {
      return await this.run(sql, params, options);
    } catch (error) {
      // Without -safe, SQL could call writefile() or edit(), and dot-commands such as .shell run.
      if (/unknown option.*-safe/i.test(error instanceof Error ? error.message : ''))
        throw new Error(
          "This editor's runtime has no built-in SQLite, and the sqlite3 command is older than 3.37, which cannot run queries safely. Update the editor, or install a newer sqlite3 on your PATH.",
        );
      throw error;
    }
  }

  private run(sql: string, params: SqlValue[], options: QueryOptions): Promise<Row[]> {
    // The shell binds `?` parameters, in order, to the keys ?1, ?2, … of its
    // parameter table, which lives in the writable temp schema.
    const bindings = params.map((value, index) => `('?${index + 1}', ${literal(value)})`).join(', ');
    const script = [
      '.parameter init',
      ...(bindings ? [`INSERT INTO temp.sqlite_parameters(key, value) VALUES ${bindings};`] : []),
      `${sql}\n;`,
      '',
    ].join('\n');
    return new Promise<Row[]>((resolve, reject) => {
      const child = spawn(this.command, ['-safe', '-readonly', '-bail', '-json', this.file], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.running.add(child);
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let failure: Error | undefined;
      const stop = (error: Error) => {
        failure ??= error;
        child.kill();
      };
      const timer = setTimeout(() => stop(timedOut(options.timeoutMs)), options.timeoutMs);
      const abort = () => stop(cancelled());
      options.signal?.addEventListener('abort', abort, { once: true });
      child.stdout!.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr!.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.on('error', (error: NodeJS.ErrnoException) =>
        stop(
          error.code === 'ENOENT'
            ? new Error(
                "This editor's runtime has no built-in SQLite and the sqlite3 command was not found. Update the editor, or install sqlite3 on your PATH.",
              )
            : error,
        ),
      );
      child.on('close', (code) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        this.running.delete(child);
        if (failure) return reject(failure);
        const message = Buffer.concat(stderr)
          .toString('utf8')
          .trim()
          .replace(/^(?:Parse error|Runtime error|Error)(?: near line \d+)?: /, '');
        if (code !== 0) return reject(new Error(message || `sqlite3 exited with code ${code}.`));
        const text = Buffer.concat(stdout).toString('utf8').trim();
        try {
          resolve(text ? (JSON.parse(text) as Row[]) : []);
        } catch {
          reject(new Error('sqlite3 returned output that is not JSON. SQLite 3.33 or later is needed.'));
        }
      });
      child.stdin!.on('error', () => undefined);
      child.stdin!.end(script);
    });
  }

  close(): Promise<void> {
    for (const child of this.running) child.kill();
    return Promise.resolve();
  }
}

/** Open a database file read-only with the best SQLite the editor runtime has. */
export function openSqlite(file: string): SqlDriver {
  return isBuiltin('node:sqlite') ? new SqliteProcessDriver(file) : new SqliteCliDriver(file);
}
