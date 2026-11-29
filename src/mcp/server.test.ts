import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { AGENT_WORKFLOWS } from '../protocol/agent-workflows';
import { createMcpServer, mcpTools, type ManifestTool } from './server';

// What an agent sees of the server: initialize and tools/list answers, as the server itself builds them from
// package.json. A change to a tool's name, description, or schema fails here until the snapshot is reviewed;
// UPDATE_SNAPSHOTS=1 npm test rewrites it.
const SNAPSHOT = 'src/mcp/tools.snapshot.json';
const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
  contributes: { languageModelTools: ManifestTool[] };
};

async function contract() {
  const server = createMcpServer({
    tools: mcpTools(manifest.contributes.languageModelTools),
    prompts: AGENT_WORKFLOWS,
    version: '0.0.0',
    windows: () => [],
    cwd: '/project',
  });
  const initialize = await server.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', clientInfo: { name: 'contract-test' }, capabilities: {} },
  });
  const tools = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const prompts = await server.handle({ jsonrpc: '2.0', id: 3, method: 'prompts/list' });
  return { initialize, tools, prompts };
}

test('initialize, tools/list, and prompts/list match the committed snapshot', async () => {
  const actual = JSON.stringify(await contract(), null, 2) + '\n';
  if (process.env.UPDATE_SNAPSHOTS) writeFileSync(SNAPSHOT, actual);
  assert.equal(
    actual,
    readFileSync(SNAPSHOT, 'utf8'),
    `What agents see changed. Review the diff, then run UPDATE_SNAPSHOTS=1 npm test to update ${SNAPSHOT}.`,
  );
});

test('every tool has a name, a description, an object schema, and read-only annotations', async () => {
  const reply = (await contract()).tools as {
    result: { tools: { name: string; description: string; inputSchema: { type?: string }; annotations: object }[] };
  };
  assert.ok(reply.result.tools.length > 0);
  for (const tool of reply.result.tools) {
    assert.match(tool.name, /^logline_[a-z_]+$/);
    assert.ok(tool.description.length > 20, tool.name);
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.deepEqual(Object.keys(tool.annotations).sort(), ['destructiveHint', 'openWorldHint', 'readOnlyHint']);
  }
});

test('unknown methods and tools get JSON-RPC errors, and notifications get no reply', async () => {
  const server = createMcpServer({ tools: [], version: '0.0.0', windows: () => [], cwd: '/project' });
  assert.deepEqual(await server.handle({ jsonrpc: '2.0', id: 1, method: 'nope' }), {
    jsonrpc: '2.0',
    id: 1,
    error: { code: -32601, message: 'Method not found: nope' },
  });
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/other' }), undefined);
  assert.equal(((await server.handle([])) as { error: { code: number } }).error.code, -32600);
  const unknown = (await server.handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'missing' },
  })) as { error: { code: number } };
  assert.equal(unknown.error.code, -32602);
});
