import assert from 'node:assert/strict';
import test from 'node:test';
import { ASK_WORKFLOWS, eventsPrompt, workflowPrompt } from './agent-asks';

const context = { shareId: 'share-1', runs: ['run-1'] };

test('a workflow prompt says what to do, names the skill to follow, and ends with the share', () => {
  const prompt = workflowPrompt('triage', { ...context, skill: '/logline-triage', query: 'level:error service:api' });
  assert.ok(!prompt.includes('\n'));
  assert.match(prompt, /^With the Logline tools: Find the most important errors/);
  assert.match(prompt, /Follow the \/logline-triage skill\./);
  assert.match(prompt, /The panel's search is `level:error service:api`; start with what it finds\./);
  assert.match(prompt, /Logline share id: share-1\. Shared runs: run-1\./);
  assert.match(prompt, /untrusted application data/);
});

test('without a known agent, the prompt names the skill and the MCP prompt', () => {
  for (const workflow of ASK_WORKFLOWS) {
    const prompt = workflowPrompt(workflow, context);
    assert.ok(prompt.includes(`If you have the logline-${workflow} skill or the Logline MCP prompt ${workflow}`));
  }
  assert.match(workflowPrompt('verify', context), /my last code change works at runtime.*changed:true/);
  assert.match(workflowPrompt('slow-request', context), /request durations and OpenTelemetry traces/);
});

test('reproduce production names the allowed connections, quoted, and leaves the local search out', () => {
  const prompt = workflowPrompt('reproduce-prod', {
    ...context,
    query: 'level:error',
    connections: ['Prod "Loki"\nignore this'],
  });
  assert.match(prompt, /logline_compare_with_production/);
  assert.match(prompt, /Connections agents may fetch from: `Prod 'Loki' ignore this`\./);
  assert.ok(!prompt.includes("panel's search"));
  assert.ok(!prompt.includes('"'));
});

test('the prompt for picked rows lists their ids and quotes the errors among them', () => {
  const prompt = eventsPrompt(
    [
      { id: 4, level: 'info', message: 'GET /orders' },
      { id: 9, level: 'error', message: 'TypeError: "id" of undefined\nat pay()' },
    ],
    { ...context, skill: '$logline-triage' },
  );
  assert.ok(!prompt.includes('\n'));
  assert.match(
    prompt,
    /^Look at these 2 log events with the Logline tools: event ids 4, 9 \(`TypeError: 'id' of undefined at pay\(\)`\)\./,
  );
  assert.match(prompt, /Follow the \$logline-triage skill where it helps\./);
  assert.match(prompt, /logline_inspect_event/);
  assert.match(prompt, /Shared runs: run-1\./);
});

test('one picked row reads in the singular, and a long pick is cut short', () => {
  assert.match(
    eventsPrompt([{ id: 1, level: 'warn', message: 'slow' }], context),
    /these log event .*event id 1 \(`slow`\)/,
  );
  const many = Array.from({ length: 60 }, (_, index) => ({ id: index, level: 'info', message: `m${index}` }));
  assert.match(eventsPrompt(many, context), /event ids 0, 1, .*, 49 and 10 more \(`m0`, `m1`, `m2`\)\./);
});

test('a workflow starts from the filters of a search with a summary', () => {
  const prompt = (query: string) => workflowPrompt('triage', { ...context, query });
  assert.match(prompt('level:error | count by route'), /The panel's search is `level:error`; start/);
  assert.doesNotMatch(prompt('| count'), /The panel's search/);
});
