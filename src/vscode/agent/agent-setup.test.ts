import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';
import type { Registration } from './agent-check';
import type { AgentLaunch } from './agent-setup';

const launch: AgentLaunch = {
  command: '/usr/bin/code',
  args: ['/home/me/.logline/mcp.js'],
  env: { ELECTRON_RUN_AS_NODE: '1' },
};

interface Answers {
  /** The label chosen in the agent picker, or undefined to close it. */
  agent?: string;
  /** The button chosen in the confirmation dialog, or undefined to dismiss it. */
  button?: string;
}

/** A check that answers as told, and says what it was asked. */
function fakeCheck(registration: Registration, started = false) {
  const calls: string[] = [];
  return {
    calls,
    check: {
      setUp: (agent: string) => calls.push(`setUp ${agent}`),
      found: (agent: string, result: string) => calls.push(`${agent} ${result}`),
      waitForStart: async () => started,
      watchRegistration: async () => registration,
    } as unknown as import('./agent-check').AgentCheck,
  };
}

/** Connect Agent with a VS Code that answers its picker and dialog, in a home folder of its own. */
async function connect(
  answers: Answers,
  host?: { name: string; file: string },
  check?: import('./agent-check').AgentCheck,
  /** The answer to the notice after the setup. */
  after?: string,
) {
  const fake = fakeVscode();
  fake.prompts.pick = (items: { label: string }[]) => items.find((item) => item.label === answers.agent);
  // Only the confirmation dialog is answered; other notices are closed.
  fake.messages.answer = (notice) =>
    notice.modal ? answers.button : notice.severity === 'warning' ? after : undefined;
  delete require.cache[require.resolve('./agent-setup')];
  const { connectAgent } = withVscode(fake.vscode, () => require('./agent-setup') as typeof import('./agent-setup'));
  await connectAgent(launch, host, undefined, undefined, check);
  // What the check found is said once it settles.
  await new Promise((resolve) => setImmediate(resolve));
  const terminal = fake.terminals.at(-1);
  return {
    offered: fake.prompts.labels,
    clipboard: fake.clipboard.written.at(-1),
    info: fake.messages.notices.info.filter((notice) => !notice.modal).map((notice) => notice.message),
    warnings: fake.messages.warnings,
    terminal: terminal && { name: terminal.name, sent: terminal.sent, shown: terminal.shown },
    commands: fake.commands.executed,
  };
}

/** Point HOME and the Claude Code config folder at a fresh temporary folder for the duration of `run`. */
async function inHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
  const home = mkdtempSync(join(tmpdir(), 'logline-connect-'));
  process.env.HOME = process.env.USERPROFILE = home;
  process.env.CLAUDE_CONFIG_DIR = join(home, '.claude');
  try {
    return await run(home);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('closing the agent picker or the confirmation changes nothing', async () => {
  await inHome(async (home) => {
    const closed = await connect({});
    assert.deepEqual(closed.offered, ['Claude Code', 'Codex', 'Other MCP client']);
    const dismissed = await connect({ agent: 'Claude Code' });
    for (const seen of [closed, dismissed]) {
      assert.equal(seen.clipboard, undefined);
      assert.equal(seen.terminal, undefined);
    }
    assert.equal(existsSync(join(home, '.claude', 'skills')), false, 'no skills before the user agrees');
  });
});

test('another MCP client gets a server entry to paste', async () => {
  const seen = await connect({ agent: 'Other MCP client' });
  assert.deepEqual(JSON.parse(seen.clipboard!).mcpServers.logline, {
    command: '/usr/bin/code',
    args: ['/home/me/.logline/mcp.js'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });
  assert.match(seen.info[0], /^Copied the Logline MCP server configuration\./);
});

test('Claude Code: Copy Command copies the registration and installs the skills', async () => {
  await inHome(async (home) => {
    const seen = await connect({ agent: 'Claude Code', button: 'Copy Command' });
    assert.match(seen.clipboard!, /^claude mcp add .* logline -- /);
    assert.ok(existsSync(join(home, '.claude', 'skills', 'logline-verify', 'SKILL.md')));
    assert.match(seen.info[0], /^Copied\. Run it in a terminal to add Logline to Claude Code\./);
    assert.match(seen.info[0], /Try \/logline-\w+/, 'Claude Code starts a skill with /');
    assert.equal(seen.terminal, undefined);
  });
});

test('Codex: Run in Terminal sends the registration to a new terminal', async () => {
  await inHome(async (home) => {
    const seen = await connect({ agent: 'Codex', button: 'Run in Terminal' });
    assert.equal(seen.terminal?.name, 'Logline · Codex');
    assert.equal(seen.terminal?.shown, true);
    assert.equal(seen.terminal?.sent.length, 1);
    assert.match(seen.terminal!.sent[0], /^codex mcp add logline /);
    assert.ok(existsSync(join(home, '.agents', 'skills', 'logline-verify', 'SKILL.md')));
    assert.match(seen.info[0], /Try \$logline-\w+/, 'Codex starts a skill with $');
    assert.equal(seen.clipboard, undefined);
  });
});

test('a skills folder that cannot be written is reported, and the agent is still connected', async () => {
  await inHome(async (home) => {
    // A file where the skills folder should be.
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'skills'), '');
    const seen = await connect({ agent: 'Claude Code', button: 'Copy Command' });
    assert.match(seen.warnings[0], /^Logline could not add its skills to /);
    assert.match(seen.clipboard!, /^claude mcp add /);
    assert.doesNotMatch(seen.info[0], /Try /, 'no skill to suggest');
  });
});

test("the editor's own agent gets Logline added to its MCP file, keeping other servers", async () => {
  await inHome(async (home) => {
    const host = { name: 'Cursor', file: join(home, '.cursor', 'mcp.json') };
    const declined = await connect({ agent: 'Cursor agent' }, host);
    assert.equal(declined.offered[0], 'Cursor agent', "the editor's agent is offered first");
    assert.equal(existsSync(host.file), false, 'declining writes nothing');

    // A new file is created with the folder Cursor opened, so the server picks this window's logs.
    await connect({ agent: 'Cursor agent', button: 'Add Server' }, host);
    let config = JSON.parse(readFileSync(host.file, 'utf8'));
    assert.deepEqual(config.mcpServers.logline.args, ['/home/me/.logline/mcp.js', '--workspace', '${workspaceFolder}']);

    writeFileSync(host.file, JSON.stringify({ mcpServers: { other: { command: 'other' } }, theme: 'dark' }));
    const added = await connect({ agent: 'Cursor agent', button: 'Add Server' }, host);
    config = JSON.parse(readFileSync(host.file, 'utf8'));
    assert.deepEqual(Object.keys(config.mcpServers), ['other', 'logline']);
    assert.equal(config.theme, 'dark');
    assert.match(added.info[0], /^Added Logline to .*mcp\.json\./);
  });
});

test('an MCP file that is not a JSON object is left alone, and the entry is copied instead', async () => {
  await inHome(async (home) => {
    const host = { name: 'Kiro', file: join(home, '.kiro', 'settings', 'mcp.json') };
    mkdirSync(join(home, '.kiro', 'settings'), { recursive: true });
    writeFileSync(host.file, '[1, 2]');
    const seen = await connect({ agent: 'Kiro agent', button: 'Add Server' }, host);
    assert.equal(readFileSync(host.file, 'utf8'), '[1, 2]');
    assert.match(seen.warnings[0], /did not change .* because it is not a JSON object/);
    assert.ok(JSON.parse(seen.clipboard!).mcpServers.logline);
  });
});

test("VS Code's built-in Copilot counts as Copilot, though no extension shows it; other editors' chat does not", async () => {
  const load = (appName: string, commands: string[], extension?: object) => {
    delete require.cache[require.resolve('./agent-setup')];
    const fake = fakeVscode({ commands: { getCommands: async () => commands } });
    fake.vscode.env.appName = appName;
    if (extension) fake.installed.add('GitHub.copilot-chat');
    return withVscode(fake.vscode, () => require('./agent-setup') as typeof import('./agent-setup'));
  };
  const builtIn = load('Visual Studio Code', ['workbench.action.chat.open']);
  assert.equal(builtIn.copilotAvailable(), false, 'not until the commands are looked up');
  await builtIn.refreshCopilot();
  assert.equal(builtIn.copilotAvailable(), true);

  const cursor = load('Cursor', ['workbench.action.chat.open']);
  await cursor.refreshCopilot();
  assert.equal(cursor.copilotAvailable(), false, 'another editor’s chat is its own agent');

  const without = load('Visual Studio Code', []);
  await without.refreshCopilot();
  assert.equal(without.copilotAvailable(), false, 'no chat, no Copilot');

  const extension = load('VSCodium', [], {});
  assert.equal(extension.copilotAvailable(), true, 'the Copilot Chat extension counts wherever it is installed');
});

test('the agents ready to read a share are Copilot, those with the skills, and the editor’s own once it lists Logline', () => {
  delete require.cache[require.resolve('./agent-setup')];
  const cursor = fakeVscode();
  cursor.vscode.env.appName = 'Cursor';
  const { readyAgents } = withVscode(cursor.vscode, () => require('./agent-setup') as typeof import('./agent-setup'));
  const file = join(mkdtempSync(join(tmpdir(), 'logline-ready-')), 'mcp.json');
  const host = { name: 'Cursor', file };
  assert.deepEqual(readyAgents(host, []), [], 'no settings file yet');
  writeFileSync(file, JSON.stringify({ mcpServers: { other: {} } }));
  assert.deepEqual(readyAgents(host, ['Codex']), ['codex']);
  writeFileSync(file, JSON.stringify({ mcpServers: { logline: { command: 'node' } } }));
  assert.deepEqual(readyAgents(host, ['Claude Code', 'Codex']), ['claude', 'codex', 'host']);
  assert.deepEqual(readyAgents(undefined, []), []);
});

test('shellQuote and promptCommand quote a prompt for each shell', () => {
  const { shellQuote, promptCommand } = withVscode(
    fakeVscode().vscode,
    () => require('./agent-setup') as typeof import('./agent-setup'),
  );
  assert.equal(shellQuote('plain', 'posix'), 'plain');
  assert.equal(shellQuote("it's", 'posix'), `'it'\\''s'`);
  assert.equal(shellQuote("a 'b'", 'powershell'), "'a ''b'''");
  assert.equal(shellQuote('say "hi"', 'cmd'), '"say ""hi"""');
  // PowerShell reads typographic single quotes as quotes: doubled, they cannot end the string.
  assert.equal(shellQuote('it\u2019s; calc', 'powershell'), "'it\u2019\u2019s; calc'");
  assert.equal(shellQuote('\u2018a\u201a\u201b', 'powershell'), "'\u2018\u2018a\u201a\u201a\u201b\u201b'");
  assert.equal(promptCommand('claude', 'Fix it', 'posix'), "claude 'Fix it'");
  assert.equal(promptCommand('claude', "a 'b'", 'powershell', 'C:\\x\\claude.exe'), "& 'C:\\x\\claude.exe' 'a ''b'''");
  // Windows shells get no double quotes to split the prompt at, and Command Prompt no %NAME% to expand.
  assert.equal(promptCommand('claude', 'Cannot read "id"', 'powershell'), "claude 'Cannot read ''id'''");
  assert.equal(promptCommand('codex', 'at 100% "%PATH%"', 'cmd'), `codex "at 100 percent ' percentPATH percent'"`);
  assert.equal(promptCommand('claude', 'say "hi" 100%', 'posix'), `claude 'say "hi" 100%'`);
});

test('a registration that succeeded says so; one that failed says so, with the terminal and the command', async () => {
  await inHome(async () => {
    const ok = fakeCheck({ result: 'registered' });
    const added = await connect({ agent: 'Codex', button: 'Run in Terminal' }, undefined, ok.check);
    assert.match(added.info[0], /^Logline is added to Codex\. Restart the agent/);
    assert.deepEqual(ok.calls, ['setUp codex', 'codex registered']);

    const bad = fakeCheck({ result: 'failed', exitCode: 127 });
    const failed = await connect(
      { agent: 'Claude Code', button: 'Run in Terminal' },
      undefined,
      bad.check,
      'Copy Command',
    );
    assert.deepEqual(failed.info, [], 'no next step for a setup that did not take');
    assert.match(failed.warnings[0], /^Adding Logline to Claude Code failed \(exit code 127\)\. The terminal says why/);
    assert.match(failed.clipboard!, /^claude mcp add /, 'Copy Command copies it to run by hand');
    assert.deepEqual(bad.calls, ['setUp claude', 'claude failed']);

    const had = fakeCheck({ result: 'registered', already: true });
    const kept = await connect({ agent: 'Claude Code', button: 'Run in Terminal' }, undefined, had.check);
    assert.deepEqual(kept.warnings, []);
    assert.match(
      kept.info[0],
      /^Claude Code already has Logline, and keeps it as it was\. .*claude mcp remove logline/,
    );

    const unsure = fakeCheck({ result: 'unknown' });
    const quiet = await connect({ agent: 'Codex', button: 'Run in Terminal' }, undefined, unsure.check);
    assert.match(quiet.info[0], /^Restart the agent/, 'as before when the command could not be followed');
  });
});

test("the editor's agent that does not start Logline is said, with Reload Window", async () => {
  await inHome(async (home) => {
    const host = { name: 'Cursor', file: join(home, '.cursor', 'mcp.json') };
    const waiting = fakeCheck({ result: 'unknown' }, false);
    const seen = await connect({ agent: 'Cursor agent', button: 'Add Server' }, host, waiting.check, 'Reload Window');
    assert.match(seen.info[0], /^Added Logline to /);
    assert.match(
      seen.warnings[0],
      /^Cursor's agent has not started Logline's server yet\. If its MCP settings list logline as off/,
    );
    assert.deepEqual(seen.commands, ['workbench.action.reloadWindow']);
    assert.deepEqual(waiting.calls, ['setUp host', 'host not_started']);

    const started = fakeCheck({ result: 'unknown' }, true);
    const quiet = await connect({ agent: 'Cursor agent', button: 'Add Server' }, host, started.check);
    assert.deepEqual(quiet.warnings, []);
    assert.deepEqual(started.calls, ['setUp host', 'host started']);
  });
});
