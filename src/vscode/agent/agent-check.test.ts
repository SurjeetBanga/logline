import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { FakeMemento, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const { AgentCheck, ConfigReader, SET_UP_KEY, STARTED_KEY } = withVscode(
  fake.vscode,
  () => require('./agent-check') as typeof import('./agent-check'),
);

const home = join('/home', 'me');

/** A disk of files by path, whose reads are counted. */
function disk(files: Record<string, string>) {
  const reads: string[] = [];
  const stamps = new Map(Object.keys(files).map((path) => [path, 1]));
  const reader = new ConfigReader(
    (path) => (path in files ? { mtimeMs: stamps.get(path)!, size: files[path].length } : undefined),
    (path) => {
      reads.push(path);
      return files[path];
    },
  );
  return { reader, reads, touch: (path: string) => stamps.set(path, (stamps.get(path) ?? 0) + 1) };
}

function check(files: Record<string, string> = {}, options: Partial<ConstructorParameters<typeof AgentCheck>[0]> = {}) {
  const global = new FakeMemento();
  const { reader, reads, touch } = disk(files);
  let now = 1000;
  const found = new AgentCheck({ global, home, env: {}, reader, now: () => now, ...options });
  return { found, global, reads, touch, files, tick: (ms: number) => (now += ms) };
}

test("Claude Code is registered by its user configuration, a folder CLAUDE_CONFIG_DIR names, or the workspace's .mcp.json", () => {
  const server = JSON.stringify({ mcpServers: { logline: {} } });
  assert.equal(check().found.registered('claude'), 'no', 'no configuration at all');
  assert.equal(check({ [join(home, '.claude.json')]: server }).found.registered('claude'), 'yes');
  assert.equal(
    check(
      { [join('/accounts/work', '.claude.json')]: server },
      { claudeDirs: () => ['/accounts/work'] },
    ).found.registered('claude'),
    'yes',
  );
  assert.equal(
    check({ [join('/repo', '.mcp.json')]: server }, { folders: () => ['/repo'] }).found.registered('claude'),
    'yes',
  );
  assert.equal(check({ [join(home, '.claude.json')]: '{"mcpServers":{}}' }).found.registered('claude'), 'no');
  const elsewhere = {
    [join(home, '.claude.json')]: JSON.stringify({ projects: { '/old': { mcpServers: { logline: {} } } } }),
  };
  assert.equal(check(elsewhere, { folders: () => ['/repo'] }).found.registered('claude'), 'no', 'another project');
  assert.equal(check(elsewhere, { folders: () => ['/old'] }).found.registered('claude'), 'yes', 'this one');
  assert.equal(check({ [join(home, '.claude.json')]: '{ half' }).found.registered('claude'), 'unknown');
});

test('Codex is registered by config.toml in CODEX_HOME or ~/.codex, and a file is read again only once it changes', () => {
  const file = join(home, '.codex', 'config.toml');
  const { found, reads, touch, files } = check({ [file]: '[mcp_servers.logline]\n' });
  assert.equal(found.registered('codex'), 'yes');
  assert.equal(found.registered('codex'), 'yes');
  assert.equal(reads.length, 1, 'unchanged, so not read again');
  files[file] = 'model = "o"\n';
  touch(file);
  assert.equal(found.registered('codex'), 'no');
  assert.equal(reads.length, 2);
  const elsewhere = join('/codex', 'config.toml');
  assert.equal(
    check({ [elsewhere]: '[mcp_servers.logline]' }, { env: { CODEX_HOME: '/codex' } }).found.registered('codex'),
    'yes',
  );
});

test('a large configuration that changes is read again only every five minutes, unless read fresh', () => {
  const file = join(home, '.claude.json');
  const files: Record<string, string> = {
    [file]: JSON.stringify({ mcpServers: {}, history: 'x'.repeat(1024 * 1024) }),
  };
  let stamp = 1;
  let now = 0;
  const reads: string[] = [];
  const reader = new ConfigReader(
    () => ({ mtimeMs: stamp, size: files[file].length }),
    (path) => {
      reads.push(path);
      return files[path];
    },
    () => now,
  );
  const found = new AgentCheck({ global: new FakeMemento(), home, env: {}, reader });
  assert.equal(found.registered('claude'), 'no');
  files[file] = JSON.stringify({ mcpServers: { logline: {} }, history: 'x'.repeat(1024 * 1024) });
  stamp++;
  now += 60_000;
  assert.equal(found.registered('claude'), 'no', 'changed a minute later, so not read yet');
  assert.equal(reads.length, 1);
  assert.equal(found.registered('claude', true), 'yes', 'read fresh, as after setup');
  assert.equal(found.registered('claude'), 'yes');
  assert.equal(reads.length, 2);
  files[file] = JSON.stringify({ mcpServers: {}, history: 'x'.repeat(1024 * 1024) });
  stamp++;
  now += 5 * 60_000;
  assert.equal(found.registered('claude'), 'no', 'read again after five minutes');
  assert.equal(reads.length, 3);
});

test('an agent is connected once its server greets Logline after it was set up', () => {
  const { found, global, tick } = check();
  assert.equal(found.stage('claude', true, 'yes'), 'not_started');
  found.started('claude-code', undefined);
  assert.equal(found.stage('claude', true, 'yes'), 'connected', 'set up by an earlier version, and started');
  tick(10);
  found.setUp('claude');
  assert.equal(found.stage('claude', true, 'yes'), 'not_started', 'set up again since');
  tick(10);
  found.started('Claude Code', undefined);
  assert.equal(found.stage('claude', true, 'yes'), 'connected');
  assert.equal(found.stage('claude', true, 'no'), 'not_registered');
  assert.equal(found.stage('claude', false, 'yes'), 'not_set_up');
  found.started('cursor-vscode', 'Cursor');
  found.started('some-client', 'Cursor');
  assert.deepEqual(Object.keys(global.stored.get(STARTED_KEY) as object).sort(), ['claude', 'host']);
  assert.deepEqual(Object.keys(global.stored.get(SET_UP_KEY) as object), ['claude']);
});

test("waiting for the editor's agent to start Logline ends when it greets, or after the time given", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { found } = check();
  const started = found.waitForStart('host', 1000);
  found.started('claude-code', 'Cursor');
  found.started('Cursor', 'Cursor');
  assert.equal(await started, true);
  const late = found.waitForStart('host', 1000);
  t.mock.timers.tick(1000);
  assert.equal(await late, false);
});

test('the command that registers Logline is followed until the agent has it, the command fails, or a minute passes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const file = join(home, '.codex', 'config.toml');
  const terminal = {} as vscode.Terminal;
  const ended = (exitCode: number | undefined, which = terminal) =>
    fake.events.onDidEndTerminalShellExecution.fire({
      terminal: which,
      exitCode,
    } as vscode.TerminalShellExecutionEndEvent);

  const files: Record<string, string> = {};
  const { reader, touch } = disk(files);
  const found = new AgentCheck({ global: new FakeMemento(), home, env: {}, reader });
  const registered = found.watchRegistration('codex', terminal, 60_000, 1000);
  files[file] = '[mcp_servers.logline]';
  touch(file);
  t.mock.timers.tick(1000);
  assert.deepEqual(await registered, { result: 'registered' });

  const failed = check().found.watchRegistration('claude', terminal);
  ended(1, {} as vscode.Terminal);
  ended(127);
  assert.deepEqual(await failed, { result: 'failed', exitCode: 127 });

  const succeeded = check().found.watchRegistration('claude', terminal);
  ended(0);
  assert.deepEqual(await succeeded, { result: 'registered' }, 'wherever its configuration is kept');

  const quiet = check().found.watchRegistration('claude', terminal, 60_000, 1000);
  t.mock.timers.tick(60_000);
  assert.deepEqual(await quiet, { result: 'unknown' });

  // Registered before the command ran: only the command's end says how it went.
  const before = check({ [file]: '[mcp_servers.logline]' }).found;
  const rerun = before.watchRegistration('codex', terminal, 60_000, 1000);
  t.mock.timers.tick(5000);
  ended(1);
  assert.deepEqual(await rerun, { result: 'failed', exitCode: 1 });
  // Claude Code refuses to add a server it has, which is no failure; a CLI that is not there is.
  const claude = check({ [join(home, '.claude.json')]: '{"mcpServers":{"logline":{}}}' }).found;
  const again = claude.watchRegistration('claude', terminal);
  ended(1);
  assert.deepEqual(await again, { result: 'registered', already: true });
  const missing = claude.watchRegistration('claude', terminal);
  ended(127);
  assert.deepEqual(await missing, { result: 'failed', exitCode: 127 });
  const unheard = before.watchRegistration('codex', terminal, 60_000, 1000);
  t.mock.timers.tick(60_000);
  assert.deepEqual(await unheard, { result: 'registered' }, 'without its end, the configuration after a minute');
});
