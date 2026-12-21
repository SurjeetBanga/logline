import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import {
  agentStage,
  type AgentStage,
  claudeHasServer,
  codexHasServer,
  isHostClient,
  type Registered,
} from '../../core/agents/agent-connection';

/** The agents Logline sets up itself. */
export type SetUpAgent = 'claude' | 'codex' | 'host';

/** Where the time each agent was last set up, and last started Logline's server, are kept. */
export const SET_UP_KEY = 'logline.agents.setUpAt';
export const STARTED_KEY = 'logline.agents.startedAt';
/** How long a command that registers Logline gets before Logline says what it found. */
export const REGISTER_WAIT_MS = 60_000;
/** How long the editor's own agent gets to start Logline's server once it is added. */
export const START_WAIT_MS = 120_000;

type Times = Partial<Record<SetUpAgent, number>>;

/** A configuration file this large is read again at most every five minutes, unless asked to be read fresh. */
const LARGE_FILE = 1024 * 1024;
const LARGE_EVERY_MS = 5 * 60_000;

/**
 * Read a configuration file at most once for each change to it. Claude Code rewrites its `.claude.json` often, and
 * it can grow to megabytes, so a large one is not read and parsed again on every change.
 */
export class ConfigReader {
  private readonly cache = new Map<
    string,
    { stamp: string; variant: string; at: number; result: Registered | 'absent' }
  >();

  constructor(
    private readonly stat: (path: string) => { mtimeMs: number; size: number } | undefined = statOf,
    private readonly read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Whether the file names the Logline server: `absent` when there is no file, `unknown` when it cannot be read.
   * `variant` names what else `has` depends on, such as the folders it looks for. `fresh` reads a large file that
   * changed even when it was read a moment ago.
   */
  check(path: string, has: (text: string) => boolean, variant = '', fresh = false): Registered | 'absent' {
    const info = this.stat(path);
    if (!info) return 'absent';
    const stamp = `${info.mtimeMs}:${info.size}`;
    const cached = this.cache.get(path);
    if (cached?.variant === variant) {
      if (cached.stamp === stamp) return cached.result;
      if (!fresh && info.size >= LARGE_FILE && this.now() - cached.at < LARGE_EVERY_MS) return cached.result;
    }
    let result: Registered;
    try {
      result = has(this.read(path)) ? 'yes' : 'no';
    } catch {
      result = 'unknown';
    }
    this.cache.set(path, { stamp, variant, at: this.now(), result });
    return result;
  }
}

function statOf(path: string): { mtimeMs: number; size: number } | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

/** Yes when any file names the server, unknown when one could not be read and none does, else no. */
function anyOf(results: (Registered | 'absent')[]): Registered {
  if (results.includes('yes')) return 'yes';
  return results.includes('unknown') ? 'unknown' : 'no';
}

export interface AgentCheckOptions {
  global: Pick<vscode.Memento, 'get' | 'update'>;
  /** Claude Code's folders named by `CLAUDE_CONFIG_DIR` or `logline.claudeConfigDirs`. */
  claudeDirs?: () => readonly string[];
  /** The workspace folders, whose `.mcp.json` can register Logline for Claude Code. */
  folders?: () => readonly string[];
  env?: NodeJS.ProcessEnv;
  home?: string;
  reader?: ConfigReader;
  now?: () => number;
  /** What a check right after setup found, for usage counts. */
  record?: (agent: SetUpAgent, result: CheckResult) => void;
}

/** What a check right after setup found: registered or not, and for the editor's own agent, started or not. */
export type CheckResult = 'registered' | 'failed' | 'unknown' | 'started' | 'not_started';

/** How the command that registers Logline went. */
export interface Registration {
  result: 'registered' | 'failed' | 'unknown';
  exitCode?: number;
  /** The agent had Logline's server before, and kept it as it was. */
  already?: boolean;
}

/**
 * What Logline knows about the agents it set up: whether each one's configuration has Logline's server, when it was
 * set up, and when it last started that server, which each agent's server says when it starts. Together they say
 * which step an agent is missing.
 */
export class AgentCheck {
  private readonly reader: ConfigReader;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private readonly now: () => number;
  private readonly waiting = new Set<{ agent: SetUpAgent; done: (started: boolean) => void }>();

  constructor(private readonly options: AgentCheckOptions) {
    this.reader = options.reader ?? new ConfigReader();
    this.env = options.env ?? process.env;
    this.home = options.home ?? homedir();
    this.now = options.now ?? Date.now;
  }

  /** Whether Claude Code or Codex has Logline's server in its configuration; `fresh` reads any file that changed. */
  registered(agent: 'claude' | 'codex', fresh = false): Registered {
    if (agent === 'codex')
      return anyOf([
        this.reader.check(
          join(this.env.CODEX_HOME || join(this.home, '.codex'), 'config.toml'),
          codexHasServer,
          '',
          fresh,
        ),
      ]);
    // Claude Code keeps its configuration in `.claude.json`, in the home folder or in the folder CLAUDE_CONFIG_DIR names;
    // there a project's own servers count only for this window's folders, as Claude Code started in them reads no other.
    const folders = this.options.folders?.() ?? [];
    const has = (text: string) => claudeHasServer(text, folders);
    const variant = folders.join('\0');
    const files = [
      join(this.home, '.claude.json'),
      ...(this.options.claudeDirs?.() ?? []).map((dir) => join(dir, '.claude.json')),
      ...folders.map((folder) => join(folder, '.mcp.json')),
    ];
    return anyOf([...new Set(files)].map((file) => this.reader.check(file, has, variant, fresh)));
  }

  /** An agent was set up just now: it has yet to start the server it was given. */
  setUp(agent: SetUpAgent): void {
    this.remember(SET_UP_KEY, agent, this.now());
  }

  /** An agent's MCP client started Logline's server, as its greeting says. */
  started(client: string | undefined, host: string | undefined): void {
    const lower = (client ?? '').toLowerCase();
    const agent: SetUpAgent | undefined = lower.includes('claude')
      ? 'claude'
      : lower.includes('codex')
        ? 'codex'
        : host && isHostClient(client, host)
          ? 'host'
          : undefined;
    if (!agent) return;
    this.remember(STARTED_KEY, agent, this.now());
    for (const waiter of this.waiting) if (waiter.agent === agent) waiter.done(true);
  }

  /** How far an agent got, from whether it is set up and its registration. */
  stage(agent: SetUpAgent, setUp: boolean, registered: Registered = 'unknown'): AgentStage {
    return agentStage({
      setUp,
      registered,
      setUpAt: this.options.global.get<Times>(SET_UP_KEY, {})[agent],
      startedAt: this.options.global.get<Times>(STARTED_KEY, {})[agent],
    });
  }

  /** Say what a check right after setup found. */
  found(agent: SetUpAgent, result: CheckResult): void {
    this.options.record?.(agent, result);
  }

  /** Resolve whether the agent starts Logline's server within the time given. */
  waitForStart(agent: SetUpAgent, ms = START_WAIT_MS): Promise<boolean> {
    return new Promise((resolve) => {
      const waiter = {
        agent,
        done: (started: boolean) => {
          clearTimeout(timer);
          this.waiting.delete(waiter);
          resolve(started);
        },
      };
      const timer = setTimeout(() => waiter.done(false), ms);
      timer.unref?.();
      this.waiting.add(waiter);
    });
  }

  /**
   * Follow the command that registers Logline with Claude Code or Codex in a terminal: registered once the agent's
   * configuration names the server, failed when the command ends with an error first, else unknown after a minute.
   * A configuration that named the server before the command ran says nothing about the command, so then only its
   * end does, or after the minute, the configuration. Claude Code refuses to add a server it has: `already` then.
   */
  watchRegistration(
    agent: 'claude' | 'codex',
    terminal: vscode.Terminal,
    ms = REGISTER_WAIT_MS,
    every = 1000,
  ): Promise<Registration> {
    return new Promise((resolve) => {
      const disposables: vscode.Disposable[] = [];
      let finished = false;
      const finish = (outcome: Registration) => {
        if (finished) return;
        finished = true;
        clearInterval(poll);
        clearTimeout(timer);
        for (const disposable of disposables) disposable.dispose();
        resolve(outcome);
      };
      // Read fresh, so the command's change to a large configuration is seen at once.
      const already = this.registered(agent, true) === 'yes';
      const look = () => {
        if (!already && this.registered(agent, true) === 'yes') finish({ result: 'registered' });
      };
      const poll = setInterval(look, every);
      const timer = setTimeout(
        () => finish({ result: already && this.registered(agent, true) === 'yes' ? 'registered' : 'unknown' }),
        ms,
      );
      poll.unref?.();
      timer.unref?.();
      const ended = vscode.window.onDidEndTerminalShellExecution;
      if (ended)
        disposables.push(
          ended((event) => {
            if (event.terminal !== terminal) return;
            look();
            // A command that succeeded registered the server, wherever its configuration is kept.
            if (event.exitCode === 0) finish({ result: 'registered' });
            else if (already && agent === 'claude' && event.exitCode === 1)
              finish({ result: 'registered', already: true });
            else if (event.exitCode !== undefined) finish({ result: 'failed', exitCode: event.exitCode });
          }),
        );
      look();
    });
  }

  private remember(key: string, agent: SetUpAgent, at: number): void {
    const times = { ...this.options.global.get<Times>(key, {}), [agent]: at };
    void Promise.resolve(this.options.global.update(key, times)).catch(() => undefined);
  }
}
