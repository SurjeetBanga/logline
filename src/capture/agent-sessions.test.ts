import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  promises,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeProjectDir, fromAgentSession } from '../core/agents/agent-session';
import { LogStore } from '../core/log-store';
import {
  AGENT_HINT_SCAN_MS,
  AGENT_IDLE_MS,
  AGENT_MAX_SESSIONS,
  AGENT_SCAN_MS,
  AgentSessionCapture,
  sessionDetail,
  shortDuration,
} from './agent-sessions';
import { Ingestion } from './ingestion';
import { RuntimeState } from './runtime-state';
import { SessionRegistry } from './session-registry';

const NOW = Date.now();
const iso = (offsetSeconds: number) => new Date(NOW - 60_000 + offsetSeconds * 1000).toISOString();

function setup(enabled: boolean, pollBytes?: number, ignoreCase = true) {
  const root = mkdtempSync(join(tmpdir(), 'logline-agents-'));
  const folder = join(root, 'shop');
  const claudeDir = join(root, 'claude');
  const codexDir = join(root, 'codex');
  const copilotDir = join(root, 'copilot');
  const chatDir = join(root, 'workspaceStorage', 'abc', 'chatSessions');
  mkdirSync(folder);
  const store = new LogStore();
  const registry = new SessionRegistry();
  let notified = 0;
  const state = new RuntimeState(() => void notified++);
  const settings: Record<string, unknown> = { 'agentSessions.enabled': enabled };
  const config = { get: <T>(key: string, fallback: T) => (key in settings ? settings[key] : fallback) as T };
  const capture = new AgentSessionCapture(config, registry, new Ingestion(store, () => undefined), state, {
    codexDir,
    copilotDir,
    now: () => clock.now,
    ignoreCase,
    ...(pollBytes ? { pollBytes } : {}),
  });
  // Files are stamped with the real time, so the clock starts when the test does, not when the module loaded.
  const clock = { now: Date.now() };
  capture.folders = () => [folder];
  capture.chatSessions = () => chatDir;
  capture.claudeDirs = async () => [claudeDir];
  const jsonl = (...entries: unknown[]) => entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
  const claudeFile = (name = 'x.jsonl', dir = claudeProjectDir(folder), home = claudeDir) => {
    mkdirSync(join(home, 'projects', dir), { recursive: true });
    return join(home, 'projects', dir, name);
  };
  return {
    root,
    folder,
    store,
    registry,
    capture,
    clock,
    settings,
    jsonl,
    claudeFile,
    codexDir,
    copilotDir,
    chatDir,
    notified: () => notified,
    cleanup: () => {
      capture.dispose();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const claudeSession = (cwd: string) => [
  { type: 'user', sessionId: 'c1', cwd, timestamp: iso(0), message: { role: 'user', content: 'Fix the checkout 500' } },
  {
    type: 'assistant',
    sessionId: 'c1',
    cwd,
    timestamp: iso(1),
    message: {
      id: 'msg_1',
      model: 'claude-opus-5-5',
      content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }],
      usage: { input_tokens: 10, output_tokens: 20 },
    },
  },
  {
    type: 'user',
    timestamp: iso(3),
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Exit code 1\nFAIL charge.test.ts' },
      ],
    },
  },
];

test('nothing is read while agent sessions are off', async () => {
  const t = setup(false);
  try {
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    assert.equal(t.capture.enabled, false);
    assert.equal(t.capture.active, 0);
    assert.equal(t.store.all().length, 0);
    assert.equal(t.registry.records.size, 0);
  } finally {
    t.cleanup();
  }
});

test('a Claude Code session in the folder becomes a run with an event per step', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const events = t.store.all();
    assert.equal(events.length, 2);
    assert.ok(events.every((event) => event.serverId === 'agent:claude-code' && event.server === 'Claude Code'));
    const [prompt, tool] = events;
    assert.equal(prompt.message, 'Fix the checkout 500');
    assert.equal(prompt.fields?.action, 'prompt');
    assert.equal(tool.level, 'error');
    assert.equal(tool.fields?.kind, 'agent');
    assert.equal(tool.fields?.agent, 'claude-code');
    assert.equal(tool.fields?.action, 'tool');
    assert.equal(tool.fields?.tool, 'Bash');
    assert.equal(tool.fields?.command, 'npm test');
    assert.equal(tool.fields?.exitCode, 1);
    assert.equal(tool.fields?.durationMs, 2000);
    const [run] = [...t.registry.records.values()];
    assert.equal(run.serverId, 'agent:claude-code');
    assert.equal(run.sourceKind, 'agent');
    assert.equal(run.events, 2);
    assert.equal(run.command, 'Fix the checkout 500');
    assert.equal(run.cwd, t.folder);
    assert.equal(run.status, 'running');
    assert.equal(run.canStop, false);
    assert.equal(tool.sessionId, run.id);
    assert.equal(t.capture.active, 1);
    assert.ok(t.notified() > 0);

    // Appended lines are read on the next poll.
    appendFileSync(
      file,
      t.jsonl(
        { type: 'ai-title', aiTitle: 'Fix checkout 500' },
        {
          type: 'assistant',
          timestamp: iso(5),
          message: { id: 'msg_2', content: [{ type: 'text', text: 'All fixed' }] },
        },
      ),
    );
    await t.capture.poll();
    assert.equal(t.store.all().length, 3);
    assert.equal(t.store.all()[2].message, 'All fixed');
    assert.equal(run.command, 'Fix checkout 500');
    assert.equal(run.events, 3);
  } finally {
    t.cleanup();
  }
});

test('sessions in every Claude Code folder are read, whatever case the folder is named in', async () => {
  const t = setup(true);
  try {
    // On Windows, Claude Code names the drive `C:` where VS Code has `c:`.
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(t.folder.toUpperCase())));
    // A second account, kept apart with CLAUDE_CONFIG_DIR.
    const github = join(t.root, 'claude-github');
    writeFileSync(
      t.claudeFile('y.jsonl', claudeProjectDir(t.folder).toUpperCase(), github),
      t.jsonl(...claudeSession(t.folder)),
    );
    t.capture.claudeDirs = async () => [join(t.root, 'claude'), github];
    await t.capture.poll();
    assert.equal(t.registry.records.size, 2);
    assert.equal(t.store.all().length, 4);
  } finally {
    t.cleanup();
  }
});

test('where folder names keep their case, a session in a folder named in another case is not read', async () => {
  const t = setup(true, undefined, false);
  try {
    writeFileSync(
      t.claudeFile('x.jsonl', claudeProjectDir(t.folder).toUpperCase()),
      t.jsonl(...claudeSession(t.folder.toUpperCase())),
    );
    writeFileSync(t.claudeFile('y.jsonl'), t.jsonl(...claudeSession(t.folder.toUpperCase())));
    await t.capture.poll();
    assert.equal(t.store.all().length, 0);
  } finally {
    t.cleanup();
  }
});

test('a folder opened through a link has the sessions of the folder it leads to', async () => {
  const t = setup(true);
  try {
    const real = realpathSync.native(t.folder);
    const link = join(t.root, 'linked-shop');
    symlinkSync(real, link, 'dir');
    t.capture.folders = () => [link];
    writeFileSync(t.claudeFile('x.jsonl', claudeProjectDir(real)), t.jsonl(...claudeSession(real)));
    await t.capture.poll();
    assert.equal(t.registry.records.size, 1);
    assert.equal(t.store.all().length, 2);
  } finally {
    t.cleanup();
  }
});

test('a session that worked in another folder is ignored', async () => {
  const t = setup(true);
  try {
    // Filed under this folder's name, but its own cwd is elsewhere.
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(join(t.root, 'other'))));
    // And a project folder named for another folder is never listed.
    writeFileSync(
      t.claudeFile('y.jsonl', claudeProjectDir(join(t.root, 'other'))),
      t.jsonl(...claudeSession(t.folder)),
    );
    await t.capture.poll();
    assert.equal(t.store.all().length, 0);
    assert.equal(t.registry.records.size, 0);
    assert.equal(t.capture.active, 0);
  } finally {
    t.cleanup();
  }
});

test('a Codex session reads its folder from session_meta', async () => {
  const t = setup(true);
  try {
    const dir = join(t.codexDir, 'sessions', '2026', '11', '15');
    mkdirSync(dir, { recursive: true });
    const item = (offset: number, payload: unknown) => ({ timestamp: iso(offset), type: 'response_item', payload });
    writeFileSync(
      join(dir, 'rollout-2026-11-15T10-00-00-abc.jsonl'),
      t.jsonl(
        { timestamp: iso(0), type: 'session_meta', payload: { id: 's1', cwd: t.folder } },
        { timestamp: iso(0), type: 'turn_context', payload: { model: 'gpt-x' } },
        item(1, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add retries' }] }),
        item(2, {
          type: 'function_call',
          name: 'shell',
          call_id: 'c1',
          arguments: JSON.stringify({ command: ['bash', '-lc', 'ls'] }),
        }),
        item(3, {
          type: 'function_call_output',
          call_id: 'c1',
          output: JSON.stringify({ output: 'boom', metadata: { exit_code: 2 } }),
        }),
      ),
    );
    // Another folder's Codex session.
    writeFileSync(
      join(dir, 'rollout-other.jsonl'),
      t.jsonl(
        { timestamp: iso(0), type: 'session_meta', payload: { id: 's2', cwd: join(t.root, 'other') } },
        item(1, { type: 'message', role: 'user', content: 'hi' }),
      ),
    );
    await t.capture.poll();
    const events = t.store.all();
    assert.deepEqual(
      events.map((event) => event.message),
      ['Add retries', 'shell  bash -lc ls  exit 2'],
    );
    assert.equal(events[0].serverId, 'agent:codex');
    assert.equal(events[1].fields?.exitCode, 2);
    assert.equal(events[1].level, 'error');
    assert.equal(events[1].fields?.command, 'bash -lc ls');
  } finally {
    t.cleanup();
  }
});

test('a session outside the folder shows nothing until it says which folder it worked in', async () => {
  const t = setup(true);
  try {
    const dir = join(t.codexDir, 'sessions', '2026', '11', '15');
    mkdirSync(dir, { recursive: true });
    const item = (offset: number, payload: unknown) => ({ timestamp: iso(offset), type: 'response_item', payload });
    // No session_meta: the folder it worked in is not known, so it may be another project's.
    writeFileSync(
      join(dir, 'rollout-unknown.jsonl'),
      t.jsonl(item(1, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'secret plan' }] })),
    );
    await t.capture.poll();
    assert.deepEqual(t.store.all(), []);
    assert.equal(t.registry.records.size, 0);
  } finally {
    t.cleanup();
  }
});

test('a removed source is no longer read', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    t.capture.stopServer('agent:claude-code');
    assert.equal(t.capture.active, 0);
    appendFileSync(file, t.jsonl({ type: 'user', timestamp: iso(9), message: { role: 'user', content: 'More' } }));
    t.clock.now += 20_000;
    await t.capture.poll();
    assert.equal(t.store.all().length, 2);
  } finally {
    t.cleanup();
  }
});

test('a removed agent is offered again, ignores new sessions, and comes back when restored', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    assert.deepEqual(t.capture.hints, []);
    t.capture.stopServer('agent:claude-code');
    assert.deepEqual(t.capture.removedAgents, ['claude-code']);
    assert.deepEqual(t.capture.hints, [{ agent: 'claude-code', label: 'Claude Code', sessions: 1 }]);
    assert.equal(t.registry.records.size, 0);
    // A session it starts after the removal is not read either.
    writeFileSync(t.claudeFile('y.jsonl'), t.jsonl(...claudeSession(t.folder)));
    t.clock.now += 20_000;
    await t.capture.poll();
    assert.equal(t.capture.active, 0);
    assert.equal(t.capture.restore('codex'), false);
    assert.equal(t.capture.restore(), true);
    assert.deepEqual(t.capture.hints, []);
    await t.capture.poll();
    assert.equal(t.capture.active, 2);
    assert.equal(t.registry.records.size, 2);
  } finally {
    t.cleanup();
  }
});

test('turning agent sessions off forgets which agents were removed', async () => {
  const t = setup(true);
  try {
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    t.capture.stopServer('agent:claude-code');
    t.settings['agentSessions.enabled'] = false;
    await t.capture.poll();
    t.settings['agentSessions.enabled'] = true;
    assert.deepEqual(t.capture.removedAgents, []);
  } finally {
    t.cleanup();
  }
});

test('a session that stops growing is exited, and running again when it grows', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    assert.equal(run.status, 'running');
    t.clock.now += AGENT_IDLE_MS + 1000;
    await t.capture.poll();
    assert.equal(run.status, 'exited');
    assert.ok(run.endedAt !== undefined);
    appendFileSync(file, t.jsonl({ type: 'user', timestamp: iso(9), message: { role: 'user', content: 'Again' } }));
    await t.capture.poll();
    assert.equal(run.status, 'running');
    assert.equal(run.endedAt, undefined);
  } finally {
    t.cleanup();
  }
});

test('an old session read over several polls has not resumed', async () => {
  const t = setup(true, 1);
  try {
    const file = t.claudeFile();
    // Longer than one read, so the first poll reads only part of it.
    const padding = {
      type: 'user',
      isMeta: true,
      timestamp: iso(5),
      message: { role: 'user', content: 'x'.repeat(1_200_000) },
    };
    writeFileSync(file, t.jsonl(...claudeSession(t.folder), padding));
    const hourAgo = new Date(NOW - 3600_000);
    utimesSync(file, hourAgo, hourAgo);
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    assert.equal(run.status, 'exited');
    t.clock.now += 2000;
    await t.capture.poll();
    assert.equal(run.status, 'exited', 'reading the rest of an old file is not activity');
    appendFileSync(file, t.jsonl({ type: 'user', timestamp: iso(9), message: { role: 'user', content: 'Again' } }));
    t.clock.now += 2000;
    await t.capture.poll();
    assert.equal(run.status, 'running', 'what is appended after it was read to its end is');
  } finally {
    t.cleanup();
  }
});

test('a new session is followed once an agent has its most, and an ended one resumes where it was read', async () => {
  const t = setup(true);
  try {
    const files = Array.from({ length: AGENT_MAX_SESSIONS }, (_, index) => {
      const file = t.claudeFile(`s${index}.jsonl`);
      writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
      const at = new Date(NOW - 3600_000 - index * 60_000);
      utimesSync(file, at, at);
      return file;
    });
    await t.capture.poll();
    assert.equal(t.capture.active, AGENT_MAX_SESSIONS);
    t.clock.now += AGENT_SCAN_MS;
    await t.capture.poll();
    const fresh = t.claudeFile('fresh.jsonl');
    writeFileSync(fresh, t.jsonl(...claudeSession(t.folder)));
    t.clock.now += AGENT_SCAN_MS;
    await t.capture.poll();
    assert.equal(t.capture.active, AGENT_MAX_SESSIONS);
    assert.equal(t.registry.records.size, AGENT_MAX_SESSIONS + 1, 'the new session is a run too');
    // The longest-ended session gave way; when it is written to again, it goes on from where it was read.
    const oldest = files.at(-1)!;
    const run = [...t.registry.records.values()].find((record) => t.capture.transcriptOf(record.id) === oldest)!;
    const before = t.store.all().filter((event) => event.sessionId === run.id).length;
    appendFileSync(oldest, t.jsonl({ type: 'user', timestamp: iso(9), message: { role: 'user', content: 'Again' } }));
    const later = new Date(t.clock.now + 1000);
    utimesSync(oldest, later, later);
    t.clock.now += AGENT_SCAN_MS;
    await t.capture.poll();
    assert.equal(t.capture.active, AGENT_MAX_SESSIONS);
    assert.equal(t.store.all().filter((event) => event.sessionId === run.id).length, before + 1);
  } finally {
    t.cleanup();
  }
});

test('turning agent sessions off stops following and ends the runs', async () => {
  const t = setup(true);
  try {
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    t.settings['agentSessions.enabled'] = false;
    await t.capture.poll();
    assert.equal(t.capture.active, 0);
    assert.equal(run.status, 'exited');
    assert.equal(run.captureComplete, true);
  } finally {
    t.cleanup();
  }
});

test('sessions older than a day are not followed, and a session can be stopped by id', async () => {
  const t = setup(true);
  try {
    const old = t.claudeFile('old.jsonl');
    writeFileSync(old, t.jsonl(...claudeSession(t.folder)));
    const past = new Date(NOW - 3 * 24 * 3600_000);
    utimesSync(old, past, past);
    await t.capture.poll();
    assert.equal(t.capture.active, 0);
    writeFileSync(t.claudeFile('new.jsonl'), t.jsonl(...claudeSession(t.folder)));
    t.clock.now += 20_000;
    await t.capture.poll();
    assert.equal(t.capture.active, 1);
    const [run] = [...t.registry.records.values()];
    t.capture.stopSessionById(run.id);
    assert.equal(t.capture.active, 0);
  } finally {
    t.cleanup();
  }
});

test('a run says what it did, and the transcript it came from is known while it is followed', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    assert.equal(run.detail, '3s · 1 tool · 1 failed');
    assert.equal(
      run.tooltip,
      'Tokens\t10 in · 20 out\nModel\tclaude-opus-5-5',
      'the tokens and model are kept for the tooltip',
    );
    assert.equal(t.capture.transcriptOf(run.id), file);
    assert.equal(t.capture.transcriptOf('other'), undefined);
  } finally {
    t.cleanup();
  }
});

test('a session detail gives its duration, tools, and failures, and its tooltip the tokens apart', () => {
  const info = (toolCalls: number, failedCalls: number, input: number, output = 0, cached = 0) => ({
    toolCalls,
    failedCalls,
    tokens: { input, output, cached },
  });
  assert.deepEqual(
    sessionDetail({ ...info(3, 1, 1000, 100, 41_100_000), startedAt: 0, lastAt: 8_040_000, model: 'm' }),
    {
      detail: '2h 14m · 3 tools · 1 failed',
      tooltip: 'Tokens\t1.0k in · 100 out · 41.1M cached\nModel\tm',
    },
  );
  assert.deepEqual(sessionDetail(info(1, 0, 5)), { detail: '1 tool', tooltip: 'Tokens\t5 in' });
  assert.deepEqual(sessionDetail(info(0, 0, 0)), { detail: '', tooltip: '' }, 'nothing is said of what is zero');
});

test('a short duration says seconds, minutes, or hours and minutes', () => {
  assert.equal(shortDuration(40_000), '40s');
  assert.equal(shortDuration(12 * 60_000), '12m');
  assert.equal(shortDuration(2 * 3_600_000), '2h');
  assert.equal(shortDuration(2 * 3_600_000 + 14 * 60_000), '2h 14m');
});

test('a clear keeps a session, its logs, and its run, and its new lines follow the old ones', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    assert.equal(run.detail, '3s · 1 tool · 1 failed');
    const before = t.store.all().map((event) => event.message);
    t.store.add({ id: 9999, level: 'error', serverId: 'api', server: 'API', message: 'app error' });
    t.store.clearExcept(fromAgentSession);
    t.registry.clearCompleted(fromAgentSession);
    assert.deepEqual(
      t.store.all().map((event) => event.message),
      before,
      "only the app's logs were cleared",
    );
    assert.equal(run.events, before.length);
    assert.equal(run.detail, '3s · 1 tool · 1 failed');
    assert.equal(run.tooltip, 'Tokens\t10 in · 20 out\nModel\tclaude-opus-5-5');
    assert.equal(t.registry.records.get(run.id), run);
    appendFileSync(
      file,
      t.jsonl({
        type: 'assistant',
        timestamp: iso(5),
        message: { id: 'msg_2', content: [{ type: 'text', text: 'All fixed' }], usage: { output_tokens: 7 } },
      }),
    );
    await t.capture.poll();
    assert.deepEqual(
      t.store.all().map((event) => event.message),
      [...before, 'All fixed'],
      'old lines are not read again',
    );
    assert.equal(run.events, before.length + 1);
    assert.equal(run.detail, '5s · 1 tool · 1 failed');
    assert.equal(run.tooltip, 'Tokens\t10 in · 27 out\nModel\tclaude-opus-5-5');
  } finally {
    t.cleanup();
  }
});

test('an ended session keeps its run and all it spent through a clear', async () => {
  const t = setup(true);
  try {
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    assert.equal(t.capture.sessionStats().length, 1);
    t.clock.now += AGENT_IDLE_MS + 1000;
    await t.capture.poll();
    t.store.clearExcept(fromAgentSession);
    t.registry.clearCompleted(fromAgentSession);
    assert.equal(t.registry.records.size, 1, 'the ended run stays in the rail');
    assert.ok(t.store.all().length > 0, 'with its logs');
    const [stat] = t.capture.sessionStats();
    assert.deepEqual(stat.tokens, { input: 10, output: 20, cached: 0 });
    assert.equal(stat.toolCalls, 1);
    assert.deepEqual(t.capture.removedTranscripts(), new Set(), 'a clear takes nothing out of usage');
  } finally {
    t.cleanup();
  }
});

test('a removed run leaves the session stats and the usage counts until sessions are read again in full', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    t.capture.forgetRun('missing');
    assert.equal(t.capture.sessionStats().length, 1, 'another run is left alone');
    t.capture.forgetRun(run.id);
    assert.deepEqual(t.capture.sessionStats(), []);
    assert.deepEqual(t.capture.removedTranscripts(), new Set([file]));
    appendFileSync(file, t.jsonl({ type: 'user', timestamp: iso(9), message: { role: 'user', content: 'Again' } }));
    t.clock.now += AGENT_SCAN_MS;
    await t.capture.poll();
    assert.deepEqual(t.capture.sessionStats(), [], 'it is not read again when it grows');
    assert.equal(t.capture.restore(), true);
    assert.deepEqual(t.capture.removedTranscripts(), new Set());
    await t.capture.poll();
    assert.equal(t.capture.sessionStats().length, 1, 'read again in full, it is counted again');
  } finally {
    t.cleanup();
  }
});

test('a removed run is counted again with its session once agent sessions are turned off and on', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    t.capture.forgetRun(run.id);
    assert.deepEqual(t.capture.removedTranscripts(), new Set([file]));
    t.settings['agentSessions.enabled'] = false;
    await t.capture.poll();
    t.settings['agentSessions.enabled'] = true;
    t.clock.now += AGENT_SCAN_MS;
    await t.capture.poll();
    assert.equal(t.capture.sessionStats().length, 1, 'listed again');
    assert.deepEqual(t.capture.removedTranscripts(), new Set(), 'and in the usage counted');
  } finally {
    t.cleanup();
  }
});

test('a session whose transcript is deleted leaves the session stats at the next scan', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    assert.equal(t.capture.sessionStats().length, 1);
    const [run] = [...t.registry.records.values()];
    assert.equal(run.status, 'running');
    rmSync(file);
    t.clock.now += AGENT_SCAN_MS;
    await t.capture.poll();
    assert.deepEqual(t.capture.sessionStats(), []);
    assert.deepEqual([run.status, run.captureComplete], ['exited', true], 'its run, whose logs stay, has ended');
  } finally {
    t.cleanup();
  }
});

test('an ended session whose run left the rail is listed again when it resumes', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    t.clock.now += AGENT_IDLE_MS + 1000;
    await t.capture.poll();
    assert.equal(run.status, 'exited');
    t.registry.clearCompleted();
    assert.equal(t.registry.records.size, 0);
    appendFileSync(file, t.jsonl({ type: 'user', timestamp: iso(9), message: { role: 'user', content: 'Again' } }));
    await t.capture.poll();
    assert.equal(t.registry.records.get(run.id), run);
    assert.equal(run.status, 'running');
    assert.equal(run.events, t.store.all().length);
    assert.equal(t.store.all().at(-1)?.sessionId, run.id);
  } finally {
    t.cleanup();
  }
});

test('a session whose logs and run are gone is read again from its start when reloaded, its run counting everything', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    t.clock.now += AGENT_IDLE_MS + 1000;
    await t.capture.poll();
    t.store.clear();
    t.registry.clearCompleted();
    assert.equal(t.registry.records.size, 0);
    assert.deepEqual(t.capture.reload({ serverId: 'agent:codex' }), [], "another agent's sessions are left");
    assert.deepEqual(t.capture.reload({ serverId: 'agent:claude-code' }), [run.id]);
    await t.capture.poll();
    assert.equal(t.registry.records.get(run.id), run, 'the run is listed again');
    assert.equal(run.events, t.store.all().length);
    assert.ok(run.events > 0);
    assert.equal(run.detail, '3s · 1 tool · 1 failed');
    assert.equal(run.tooltip, 'Tokens\t10 in · 20 out\nModel\tclaude-opus-5-5', 'the tokens are counted again');
    assert.equal(run.status, 'exited', 'reading old lines again is not activity');
    const once = t.store.all().length;
    t.store.clear();
    assert.deepEqual(t.capture.reload({ sessionId: run.id }), [run.id]);
    assert.deepEqual(t.capture.reload({ sessionId: 'missing' }), []);
    await t.capture.poll();
    assert.equal(t.store.all().length, once, 'read once, not twice');
  } finally {
    t.cleanup();
  }
});

test('a session reloaded while it is being read is read once, from its start', async () => {
  const t = setup(true);
  try {
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    t.store.clear();
    // The poll under way reads this line with the old tail; reloaded, only the new tail's reading counts.
    appendFileSync(file, t.jsonl({ type: 'user', timestamp: iso(9), message: { role: 'user', content: 'Again' } }));
    const polling = t.capture.poll();
    t.capture.reload();
    await polling;
    await t.capture.poll();
    assert.equal(t.store.all().length, run.events);
    assert.equal(t.store.all().filter((event) => event.message === 'Again').length, 1, 'nothing twice');
    assert.equal(t.store.all()[0].message, 'Fix the checkout 500', 'read from the start');
  } finally {
    t.cleanup();
  }
});

test('reloading every session brings back a removed agent', async () => {
  const t = setup(true);
  try {
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    t.capture.stopServer('agent:claude-code');
    assert.deepEqual(t.capture.removedAgents, ['claude-code']);
    t.capture.reload();
    assert.deepEqual(t.capture.removedAgents, []);
    await t.capture.poll();
    await t.capture.poll();
    assert.equal(t.capture.active, 1);
  } finally {
    t.cleanup();
  }
});

test('while agent sessions are off, the agents with sessions in the folder are offered, without following them', async () => {
  const t = setup(false);
  try {
    writeFileSync(t.claudeFile('a.jsonl'), t.jsonl(...claudeSession(t.folder)));
    writeFileSync(t.claudeFile('b.jsonl'), t.jsonl(...claudeSession(t.folder)));
    // A sibling folder whose name starts with this one's is filed under a matching prefix, but worked elsewhere.
    writeFileSync(
      t.claudeFile('c.jsonl', `${claudeProjectDir(t.folder)}-site`),
      t.jsonl(...claudeSession(`${t.folder}-site`)),
    );
    // A subfolder's session counts.
    writeFileSync(
      t.claudeFile('d.jsonl', `${claudeProjectDir(t.folder)}-api`),
      t.jsonl(...claudeSession(join(t.folder, 'api'))),
    );
    const dir = join(t.codexDir, 'sessions', '2026', '11', '15');
    mkdirSync(dir, { recursive: true });
    const meta = (cwd: string) => t.jsonl({ timestamp: iso(0), type: 'session_meta', payload: { id: 's', cwd } });
    writeFileSync(join(dir, 'rollout-here.jsonl'), meta(t.folder));
    writeFileSync(join(dir, 'rollout-other.jsonl'), meta(join(t.root, 'other')));
    const before = t.notified();
    await t.capture.poll();
    assert.deepEqual(
      t.capture.hints.map((hint) => ({ ...hint })),
      [
        { agent: 'claude-code', label: 'Claude Code', sessions: 3 },
        { agent: 'codex', label: 'Codex', sessions: 1 },
      ],
    );
    assert.ok(t.notified() > before, 'the panel hears of the offer');
    assert.equal(t.capture.active, 0);
    assert.equal(t.store.all().length, 0);
    assert.equal(t.registry.records.size, 0);

    // The folders are listed again only after a while.
    writeFileSync(join(dir, 'rollout-later.jsonl'), meta(t.folder));
    t.clock.now += 10_000;
    await t.capture.poll();
    assert.equal(t.capture.hints[1].sessions, 1);
    t.clock.now += AGENT_HINT_SCAN_MS;
    await t.capture.poll();
    assert.equal(t.capture.hints[1].sessions, 2);

    // Once on, nothing is offered: the sessions are shown.
    t.settings['agentSessions.enabled'] = true;
    assert.deepEqual(t.capture.hints, []);
    await t.capture.poll();
    assert.equal(t.capture.active, 5);
  } finally {
    t.cleanup();
  }
});

test('with no sessions in the folder, nothing is offered', async () => {
  const t = setup(false);
  try {
    writeFileSync(
      t.claudeFile('x.jsonl', claudeProjectDir(join(t.root, 'elsewhere'))),
      t.jsonl(...claudeSession(t.root)),
    );
    await t.capture.poll();
    assert.deepEqual(t.capture.hints, []);
  } finally {
    t.cleanup();
  }
});

/** A Copilot CLI session folder: session-state/<id>/events.jsonl. */
function copilotCliSession(t: ReturnType<typeof setup>, id: string, cwd: string, ...events: [string, unknown][]) {
  const dir = join(t.copilotDir, 'session-state', id);
  mkdirSync(dir, { recursive: true });
  const lines = [['session.start', { sessionId: id, context: { cwd } }], ...events] as [string, unknown][];
  writeFileSync(
    join(dir, 'events.jsonl'),
    t.jsonl(...lines.map(([type, data], index) => ({ type, timestamp: iso(index), data }))),
  );
}

test('a Copilot CLI session in the folder is read; one in another folder is ignored', async () => {
  const t = setup(true);
  try {
    copilotCliSession(
      t,
      'here',
      join(t.folder, 'api'),
      ['user.message', { content: 'Why is login slow?' }],
      ['tool.execution_start', { toolCallId: 't1', toolName: 'bash', arguments: { command: 'npm run bench' } }],
      ['tool.execution_complete', { toolCallId: 't1', success: true, shellExecution: { exitCode: 0 } }],
    );
    copilotCliSession(t, 'elsewhere', join(t.root, 'other'), ['user.message', { content: 'hi' }]);
    await t.capture.poll();
    assert.deepEqual(
      t.store.all().map((event) => [event.serverId, event.server, event.message]),
      [
        ['agent:copilot', 'Copilot', 'Why is login slow?'],
        ['agent:copilot', 'Copilot', 'bash  npm run bench  exit 0'],
      ],
    );
    const [run] = [...t.registry.records.values()];
    assert.equal(run.command, 'Why is login slow?');
    assert.equal(run.cwd, join(t.folder, 'api'));
    assert.equal(t.capture.active, 1);
  } finally {
    t.cleanup();
  }
});

test("a Copilot Chat session in the workspace's storage is read as the folder's, as it changes", async () => {
  const t = setup(true);
  try {
    mkdirSync(t.chatDir, { recursive: true });
    const file = join(t.chatDir, 'chat-1.jsonl');
    const request = { requestId: 'r1', timestamp: NOW - 30_000, message: { text: 'Fix the flaky test' }, response: [] };
    writeFileSync(
      file,
      t.jsonl({ kind: 0, v: { sessionId: 'chat-1', creationDate: NOW - 40_000, requests: [request] } }),
    );
    writeFileSync(join(t.chatDir, 'notes.txt'), 'not a session');
    await t.capture.poll();
    assert.deepEqual(
      t.store.all().map((event) => event.message),
      ['Fix the flaky test'],
    );
    const [run] = [...t.registry.records.values()];
    assert.equal(run.serverId, 'agent:copilot');
    assert.equal(run.cwd, t.folder);
    appendFileSync(
      file,
      t.jsonl(
        { kind: 2, k: ['requests', 0, 'response'], v: [{ value: 'It waits on a timer; fixed.' }] },
        { kind: 1, k: ['requests', 0, 'result'], v: {} },
      ),
    );
    await t.capture.poll();
    assert.deepEqual(
      t.store.all().map((event) => event.message),
      ['Fix the flaky test', 'It waits on a timer; fixed.'],
    );
    assert.equal(t.capture.transcriptOf(run.id), file);
  } finally {
    t.cleanup();
  }
});

test('Copilot is offered with its CLI and Chat sessions in the folder counted together', async () => {
  const t = setup(false);
  try {
    copilotCliSession(t, 'here', t.folder);
    copilotCliSession(t, 'elsewhere', join(t.root, 'other'));
    mkdirSync(t.chatDir, { recursive: true });
    writeFileSync(join(t.chatDir, 'chat-1.jsonl'), t.jsonl({ kind: 0, v: { sessionId: 'chat-1', requests: [] } }));
    await t.capture.poll();
    assert.deepEqual(
      t.capture.hints.map((hint) => ({ ...hint })),
      [{ agent: 'copilot', label: 'Copilot', sessions: 2 }],
    );
  } finally {
    t.cleanup();
  }
});

test('session stats list each session with its run id and spending', async () => {
  const t = setup(true);
  try {
    assert.deepEqual(t.capture.sessionStats(), []);
    const file = t.claudeFile();
    writeFileSync(file, t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const [run] = [...t.registry.records.values()];
    const [stat] = t.capture.sessionStats();
    assert.equal(stat.id, run.id);
    assert.equal(stat.serverId, 'agent:claude-code');
    assert.equal(stat.agent, 'Claude Code');
    assert.equal(stat.title, 'Fix the checkout 500');
    assert.equal(stat.model, 'claude-opus-5-5');
    assert.deepEqual(stat.tokens, { input: 10, output: 20, cached: 0 });
    assert.equal(stat.toolCalls, 1);
    assert.equal(stat.failedCalls, 1);
    assert.ok(stat.lastAt);
  } finally {
    t.cleanup();
  }
});

test('a transcript that cannot be checked for a moment is not one that was deleted', async (context) => {
  const t = setup(true);
  try {
    writeFileSync(t.claudeFile(), t.jsonl(...claudeSession(t.folder)));
    await t.capture.poll();
    const access = context.mock.method(promises, 'access', async () => {
      throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
    });
    t.clock.now += AGENT_SCAN_MS;
    await t.capture.poll();
    assert.ok(access.mock.callCount() > 0);
    assert.equal(t.capture.sessionStats().length, 1);
  } finally {
    t.cleanup();
  }
});
