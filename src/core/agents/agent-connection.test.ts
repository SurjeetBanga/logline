import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentStage, claudeHasServer, codexHasServer, isHostClient } from './agent-connection';

test('an agent set up is registered, then connected once it starts Logline after the setup', () => {
  assert.equal(agentStage({ setUp: false, registered: 'yes' }), 'not_set_up');
  assert.equal(agentStage({ setUp: true, registered: 'no', startedAt: 5 }), 'not_registered');
  assert.equal(agentStage({ setUp: true, registered: 'yes' }), 'not_started');
  assert.equal(
    agentStage({ setUp: true, registered: 'unknown', setUpAt: 10, startedAt: 5 }),
    'not_started',
    'an earlier setup',
  );
  assert.equal(agentStage({ setUp: true, registered: 'yes', setUpAt: 10, startedAt: 10 }), 'connected');
  assert.equal(
    agentStage({ setUp: true, registered: 'unknown', startedAt: 5 }),
    'connected',
    'set up by an earlier version',
  );
});

test("Claude Code's configuration has Logline at user scope or for this window's project", () => {
  assert.equal(claudeHasServer(JSON.stringify({ mcpServers: { logline: { command: 'code' } } })), true);
  const project = JSON.stringify({ projects: { '/repo': { mcpServers: { logline: {} } } } });
  assert.equal(claudeHasServer(project, ['/repo/']), true);
  assert.equal(claudeHasServer(project, ['/other']), false, "another project's server is not read here");
  assert.equal(claudeHasServer(project), false);
  const windows = JSON.stringify({ projects: { 'C:/Users/me/shop': { mcpServers: { logline: {} } } } });
  assert.equal(claudeHasServer(windows, ['c:\\Users\\me\\shop']), true);
  assert.equal(claudeHasServer(JSON.stringify({ mcpServers: { other: {} }, projects: { '/repo': {} } })), false);
  assert.equal(claudeHasServer('{}'), false);
  assert.throws(() => claudeHasServer('not json'));
});

test("Codex's config.toml has Logline as a table of its own", () => {
  assert.equal(codexHasServer('[mcp_servers.logline]\ncommand = "code"\n'), true);
  assert.equal(codexHasServer('model = "x"\n\n  [mcp_servers."logline"]\n'), true);
  assert.equal(codexHasServer('[mcp_servers.logline.env]\n'), false, 'only its env table, which needs the server too');
  assert.equal(codexHasServer('[mcp_servers.loglines]\n# [mcp_servers.logline]'), false);
});

test("the editor's own agent is known by the name its client gives", () => {
  assert.equal(isHostClient('cursor-vscode', 'Cursor'), true);
  assert.equal(isHostClient('Codeium Windsurf', 'Windsurf'), true);
  assert.equal(isHostClient('windsurf-client', 'Devin Desktop'), true);
  assert.equal(isHostClient('Kiro', 'Kiro'), true);
  assert.equal(isHostClient('claude-code', 'Cursor'), false);
  assert.equal(isHostClient(undefined, 'Cursor'), false);
  assert.equal(isHostClient('cursor', ''), false);
});
