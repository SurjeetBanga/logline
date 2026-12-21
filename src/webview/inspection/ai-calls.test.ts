import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayText } from '../../core/display-text';
import { PRICES_AS_OF } from '../../core/model-prices';
import {
  Element,
  viewer,
  aiCallsReply,
  aiCallReply,
  clickOn,
  clock,
  railSnapshot,
  sent,
} from '../../test/webview-harness';

test('the AI calls tab lists calls with totals and opens a conversation with its tool results', () => {
  const { get, app, dom, receive, messages } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 100,
      status: 'Running',
      command: '',
      running: false,
      total: 0,
      retained: 0,
      discarded: 0,
      bytes: 0,
      maxBytes: 1,
      truncated: 0,
      events: [],
      columns: [],
      page: 0,
      pages: 1,
      matched: 0,
      ...extra,
    });
  snapshot({});
  assert.equal(get('aiCalls').hidden, false, 'the AI tab is always there, before any GenAI span arrives');
  // While the receiver runs, LLM calls say how to send calls.
  snapshot({ otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  assert.equal(get('metrics').hidden, false, 'Metrics shows while the receiver runs');
  get('aiCalls').listeners.get('click')!();
  assert.equal(get('aiCallsView').dataset.section, 'fixes', 'without calls, a fix, or a share, the tab opens on Fixes');
  railButtonOf(get, 'section:calls').listeners.get('click')!();
  assert.equal(get('aiCallsView').dataset.section, 'calls');
  assert.equal(get('aiSection').hidden, true);
  const none = {
    type: 'aiCalls',
    aiCalls: {
      calls: [],
      total: 0,
      modelCalls: 0,
      toolCalls: 0,
      agentRuns: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      models: [],
      tools: [],
    },
  };
  receive(none);
  const card = () => get('aiCallsTiles').children[0];
  assert.equal(card().children[0].children[0].textContent, 'No LLM calls yet');
  assert.match(card().children[0].children[1].textContent, / to http:\/\/127\.0\.0\.1:4318\.$/);
  assert.equal(card().children.length, 1, 'no Receive OpenTelemetry while the receiver runs');
  assert.equal(get('aiCallsStatus').textContent, 'No LLM calls yet', 'the status announces the empty list');
  assert.equal(get('aiCallsControls').hidden, true, 'filters wait for calls to filter');
  assert.equal(get('aiCallsTable').hidden, true);
  // The receiver stopping changes the card at once, without another list from the host.
  snapshot({});
  const start = card().children[1].children[0];
  assert.equal(start.textContent, 'Receive OpenTelemetry');
  assert.match(card().children[0].children[1].textContent, /^Start the OpenTelemetry receiver/);
  assert.equal(get('aiCallsStatus').textContent, 'No LLM calls yet · the OpenTelemetry receiver is stopped');
  get('aiCallsTiles').listeners.get('click')!(clickOn('[data-action="otlp"]', start));
  assert.deepEqual(sent(messages).at(-1), { type: 'toggleOtlp', enabled: true });
  snapshot({ otlp: { running: true, endpoint: 'http://127.0.0.1:4318' } });
  assert.equal(card().children.length, 1, 'the button goes once the receiver starts');
  assert.match(card().children[0].children[1].textContent, / to http:\/\/127\.0\.0\.1:4318\.$/);
  snapshot({});
  assert.equal(app.views.active(), 'aiCalls', 'stopping the receiver leaves the tab where it is');
  snapshot({ aiCalls: { calls: 3, revision: 1 } });
  assert.equal(railButtonOf(get, 'section:calls').querySelector('.rail-meta')?.textContent, '3');
  get('aiCalls').listeners.get('click')!();
  assert.equal(app.views.active(), 'aiCalls');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCalls' }, 'the section chosen is kept');
  const call = (extra: Record<string, unknown>) => ({
    traceId: 't1',
    kind: 'model',
    operation: 'chat',
    name: 'chat gpt-4o',
    service: 'agent',
    startMs: 0,
    durationMs: 1200,
    error: false,
    hasContent: true,
    ...extra,
  });
  receive({
    type: 'aiCalls',
    aiCalls: {
      calls: [
        call({ spanId: 's3', model: 'gpt-4o', inputTokens: 40, outputTokens: 4096, finishReasons: ['length'] }),
        call({ spanId: 's2', kind: 'tool', operation: 'execute_tool', tool: 'get_weather', durationMs: 180 }),
        call({ spanId: 's1', model: 'gpt-4o', inputTokens: 1204, outputTokens: 86, error: true, errorMessage: '429' }),
      ],
      total: 3,
      modelCalls: 2,
      toolCalls: 1,
      agentRuns: 0,
      errors: 1,
      inputTokens: 1244,
      outputTokens: 4182,
      cachedTokens: 622,
      p50Ms: 1200,
      p95Ms: 1200,
      models: [
        {
          model: 'gpt-4o',
          provider: 'openai',
          calls: 2,
          errors: 1,
          inputTokens: 1244,
          outputTokens: 4182,
          cachedTokens: 622,
          p50Ms: 1200,
          p95Ms: 1200,
        },
      ],
      tools: [{ tool: 'get_weather', calls: 1, errors: 0, p95Ms: 180 }],
    },
  });
  assert.match(get('aiCallsStatus').textContent, /^3 AI calls · 1 failed/);
  assert.deepEqual(
    get('aiCallsTiles').children.map((tile) => tile.children.map((part) => part.textContent)),
    [
      ['Model calls', '2', '1 failed'],
      ['Tokens', '1,244 → 4,182', '50% of input cached'],
      ['Latency', 'p50 1.20 s', 'p95 1.20 s'],
      ['Tool calls', '1'],
      ['Cost', '≈ $0.04', `At API prices of ${PRICES_AS_OF}`],
    ],
  );
  const rows = () => get('aiCallRows').children;
  assert.deepEqual(
    rows().map((row) => row.children[1].textContent),
    ['◆ chat gpt-4o', '⚙ tool get_weather', '◆ chat gpt-4o'],
  );
  assert.equal(rows()[0].children[3].textContent, '40 → 4,096');
  assert.match(rows()[0].children[5].className, /ai-cut-short/, 'a response cut off by its limit stands out');
  assert.match(rows()[2].className, /trace-error/);
  const railButton = (key: string) => railButtonOf(get, key);
  railButton('kind:tool').listeners.get('click')!();
  assert.equal(rows().length, 1);
  railButton('kind:tool').listeners.get('click')!();
  railButton('errors').listeners.get('click')!();
  assert.deepEqual(
    rows().map((row) => row.dataset.spanId),
    ['s1'],
  );
  railButton('errors').listeners.get('click')!();
  railButton('model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(
    rows().map((row) => row.dataset.spanId),
    ['s3', 's1'],
    'a model narrows the list to exactly its calls',
  );
  assert.equal(railButton('model:gpt-4o').attributes['aria-current'], 'true');
  assert.match(get('aiCallsStatus').textContent, /gpt-4o only/);
  railButton('model:gpt-4o').listeners.get('click')!();
  assert.equal(rows().length, 3, 'choosing the model again shows every call');

  get('aiCallRows').listeners.get('click')!({ target: rows()[0] });
  assert.equal(app.views.active(), 'aiCalls', 'the list stays beside the conversation');
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  assert.equal(get('inspectorTitle').textContent, 'AI call', 'until the reply names the call');
  assert.equal(get('aiCalls').attributes['aria-selected'], 'true', 'a call belongs to the AI calls tab');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCall', traceId: 't1', spanId: 's3' });
  receive({ type: 'aiCall', traceId: 't1', spanId: 'other', detail: undefined });
  assert.equal(get('aiCallStatus').textContent, 'Loading…', 'a reply for another call is ignored');
  receive({
    type: 'aiCall',
    traceId: 't1',
    spanId: 's3',
    detail: {
      call: call({ spanId: 's3', model: 'gpt-4o', provider: 'openai', inputTokens: 40, outputTokens: 4096 }),
      messages: [
        { role: 'system', parts: [{ kind: 'text', text: 'Be brief.\nUse tools.' }] },
        { role: 'user', parts: [{ kind: 'text', text: 'Weather in Paris?' }] },
        {
          role: 'assistant',
          output: true,
          parts: [{ kind: 'tool_call', name: 'get_weather', id: 'c1', value: '{ "city": "Paris" }' }],
        },
      ],
      toolRuns: { c1: { spanId: 's2', tool: 'get_weather', durationMs: 180, error: false, result: '{ "high": 14 }' } },
      conversation: [
        { traceId: 't1', spanId: 's1' },
        { traceId: 't1', spanId: 's3' },
      ],
      position: 1,
    },
  });
  assert.equal(get('inspectorTitle').textContent, '◆ chat gpt-4o');
  assert.equal(get('inspectorTitle').title, 'chat gpt-4o\nTrace t1\nSpan s3');
  assert.equal(get('inspectorNav').children[0], get('aiCallNavigation'));
  assert.equal(get('inspectorBody').children[0], get('aiCallView'));
  assert.equal(get('aiCallStatus').textContent, 'openai · 1.20 s · 40 in → 4,096 out · ≈ $0.04');
  assert.equal(get('aiCallNavigation').hidden, false);
  assert.equal(get('aiCallPosition').textContent, '2 of 2');
  assert.equal(get('aiCallNext').disabled, true);
  const [system, user, response] = get('aiCallTranscript').children;
  assert.equal(system.children[0].children[0].textContent, 'System instructions (2 lines)');
  assert.equal(system.children[0].open, false, 'instructions start collapsed');
  assert.deepEqual(
    user.children.map((part) => part.textContent),
    ['User', 'Weather in Paris?'],
  );
  const tool = response.children[1];
  assert.equal(response.children[0].textContent, 'Response');
  assert.equal(tool.children[0].textContent, 'Tool call get_weather · ok · 180 ms');
  assert.deepEqual(
    tool.children.slice(1).map((part) => part.textContent),
    ['{ "city": "Paris" }', 'Result', '{ "high": 14 }'],
  );
  get('aiCallCopy').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'copyAiCall', traceId: 't1', spanId: 's3' });
  get('aiCallPrevious').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCall', traceId: 't1', spanId: 's1' });
  receive({
    type: 'aiCall',
    traceId: 't1',
    spanId: 's1',
    detail: {
      call: call({ spanId: 's1', hasContent: false }),
      messages: [],
      toolRuns: {},
      conversation: [{ traceId: 't1', spanId: 's1' }],
      position: 0,
    },
  });
  assert.match(get('aiCallTranscript').children[0].textContent, /no message content.*content capture/);
  assert.equal(get('aiCallNavigation').hidden, true, 'a lone call has nothing to step through');
  get('aiCallTrace').listeners.get('click')!();
  assert.equal(app.views.active(), 'traces');
  assert.equal(dom.body.dataset.inspector, 'trace', 'the trace replaces the call in the inspector');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 't1' });
  // The waterfall's chip on a GenAI span opens that call.
  receive({
    type: 'trace',
    trace: {
      traceId: 't1',
      durationMs: 1200,
      services: ['agent'],
      errors: 0,
      omitted: 0,
      hotspots: [],
      logs: [],
      spans: [
        {
          spanId: 's3',
          name: 'chat gpt-4o',
          service: 'agent',
          kind: 'client',
          offsetMs: 0,
          durationMs: 1200,
          selfMs: 1200,
          depth: 0,
          error: false,
          critical: true,
          attributes: {},
          events: [],
          genAi: { kind: 'model', label: 'gpt-4o', inputTokens: 40, outputTokens: 4096 },
        },
        {
          spanId: 's2',
          name: 'execute_tool get_weather',
          service: 'agent',
          kind: 'internal',
          offsetMs: 0,
          durationMs: 180,
          selfMs: 180,
          depth: 1,
          error: false,
          critical: false,
          attributes: {},
          events: [],
          genAi: { kind: 'tool', label: 'tool · get_weather' },
        },
        {
          spanId: 's0',
          name: 'invoke_agent planner',
          service: 'agent',
          kind: 'internal',
          offsetMs: 0,
          durationMs: 3000,
          selfMs: 10,
          depth: 0,
          error: false,
          critical: false,
          attributes: {},
          events: [],
          genAi: { kind: 'agent', label: 'planner', modelCalls: { calls: 2, inputTokens: 1240, outputTokens: 98 } },
        },
      ],
    },
  });
  const chipOf = (index: number) => get('traceRows').children[index].children[0].children[0].children[1];
  const chip = chipOf(0);
  assert.equal(chip.children[1].textContent, '40 → 4.1K tok', 'the model is already in the name');
  assert.match(chipOf(1).className, /icon-only/, 'a tool run adds nothing its name does not say');
  assert.equal(chipOf(1).attributes['aria-label'], 'Open tool · get_weather in AI calls');
  assert.equal(chipOf(2).children[1].textContent, '2 calls · 1.2K → 98 tok', 'an agent run totals its calls');
  get('traceRows').listeners.get('click')!({ target: chip });
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(dom.body.dataset.inspector, 'aiCall', 'the call replaces the trace in the inspector');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aiCall', traceId: 't1', spanId: 's3' });
  get('inspectorClose').listeners.get('click')!();
  assert.equal(app.views.active(), 'aiCalls', 'closing the conversation leaves the list');
  snapshot({});
  assert.equal(app.views.active(), 'aiCalls', 'the AI tab stays once its calls are gone');
});

test('a tool call id named like an object property has no run', () => {
  const { get, receive } = viewer();
  const target = { closest: () => ({ dataset: { traceId: 't', spanId: 's' } }) };
  get('aiCallRows').listeners.get('click')!({ target });
  receive({
    type: 'aiCall',
    traceId: 't',
    spanId: 's',
    detail: {
      call: { kind: 'model', name: 'chat', operation: 'chat', traceId: 't', spanId: 's', durationMs: 1, startMs: 0 },
      messages: [{ role: 'assistant', parts: [{ kind: 'tool_call', name: 'lookup', id: 'constructor', value: '{}' }] }],
      toolRuns: {},
      conversation: [{ traceId: 't', spanId: 's' }],
      position: 0,
    },
  });
  const block = get('aiCallTranscript').children[0].children.at(-1)!;
  assert.equal(block.children[0].textContent, 'Tool call lookup');
});

/** A viewer whose AI calls tab shows, already on that tab with its list loaded. */
function aiCallsViewer() {
  const t = viewer({}, { snapshot: { aiCalls: { calls: 3, revision: 1 } } });
  t.get('aiCalls').listeners.get('click')!();
  t.receive(aiCallsReply());
  return t;
}

function railButtonOf(get: (id: string) => Element, key: string): Element {
  return get('tabRailList')
    .children.map((child) => child.children[0])
    .find((button) => button?.dataset.railKey === key)!;
}

test('an AI call opens beside the list, steps with previous and next, and closes with the inspector', () => {
  const { get, app, dom, receive, messages } = aiCallsViewer();
  const rows = () => get('aiCallRows').children;
  get('aiCallRows').listeners.get('click')!({ target: rows()[1] });
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(get('aiCallsView').hidden, false, 'the list stays shown');
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  assert.equal(get('inspectorTitle').textContent, 'AI call');
  assert.equal(get('inspectorBody').children[0], get('aiCallView'));
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's2' });
  receive(aiCallReply('s2', ['s1', 's2', 's3'], { kind: 'tool', operation: 'execute_tool', tool: 'get_weather' }));
  assert.equal(get('inspectorTitle').textContent, '⚙ tool get_weather');
  assert.equal(get('inspectorNav').children[0], get('aiCallNavigation'));
  assert.equal(get('aiCallPosition').textContent, '2 of 3');
  get('aiCallNext').listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's3' });
  assert.equal(get('inspectorTitle').textContent, 'AI call', 'the call is replaced in place');
  assert.equal(dom.body.dataset.inspector, 'aiCall');
  receive(aiCallReply('s2', ['s1', 's2', 's3']));
  assert.equal(get('inspectorTitle').textContent, 'AI call', 'the reply for the call it replaced is ignored');
  receive(aiCallReply('s3', ['s1', 's2', 's3']));
  assert.equal(get('inspectorTitle').textContent, '◆ chat gpt-4o');
  get('aiCallPrevious').listeners.get('click')!();
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's2' });
  // Enter on a row opens it too.
  let prevented = false;
  get('aiCallRows').listeners.get('keydown')!({
    key: 'Enter',
    target: rows()[2],
    preventDefault: () => (prevented = true),
  });
  assert.equal(prevented, true);
  assert.deepEqual(sent(messages).at(-1), { type: 'aiCall', traceId: 't1', spanId: 's1' });
  get('inspectorClose').listeners.get('click')!();
  assert.equal(get('inspector').hidden, true);
  assert.equal(dom.body.dataset.inspector, undefined);
  assert.equal(app.views.active(), 'aiCalls', 'closing leaves the list');
  receive(aiCallReply('s1', ['s1']));
  assert.equal(get('aiCallTranscript').children.length, 0, 'a late reply is ignored');
  assert.equal(get('inspector').hidden, true);
});

test('an AI call closes with Escape or when its tab is left', () => {
  for (const close of [
    ({ get }: ReturnType<typeof viewer>) =>
      get('inspector').listeners.get('keydown')!({ key: 'Escape', stopPropagation() {} }),
    ({ get }: ReturnType<typeof viewer>) => get('logsTab').listeners.get('click')!(),
  ]) {
    const t = aiCallsViewer();
    t.get('aiCallRows').listeners.get('click')!({ target: t.get('aiCallRows').children[0] });
    assert.equal(t.dom.body.dataset.inspector, 'aiCall');
    close(t);
    assert.equal(t.get('inspector').hidden, true);
    t.receive(aiCallReply('s3', ['s3']));
    assert.equal(t.get('aiCallTranscript').children.length, 0);
  }
});

test('the AI calls rail narrows the list by model and kind, shows only errors, and All calls resets it', () => {
  const { get, receive } = aiCallsViewer();
  const rows = () => get('aiCallRows').children.map((row) => row.dataset.spanId);
  assert.equal(get('tabRailTitle').textContent, 'AI');
  const items = get('tabRailList').children.map(
    (child) => child.children[0]?.dataset.railKey ?? child.children[0]?.textContent,
  );
  assert.deepEqual(
    items.filter((key) => key !== undefined && !displayText(key).includes(':')),
    ['Calls', 'all', 'Models', 'Kind', 'Show', 'errors'],
    'the items and their headings, with kinds that have no calls left out',
  );
  assert.deepEqual(
    items.filter((key) => displayText(key).includes(':')),
    [
      'section:fixes',
      'section:sharing',
      'section:sessions',
      'section:calls',
      'model:gpt-4o',
      'model:claude-sonnet',
      'kind:model',
      'kind:tool',
    ],
  );
  const parts = (key: string) =>
    ['.rail-name', '.rail-status', '.rail-meta'].map((name) => railButtonOf(get, key).querySelector(name)?.textContent);
  assert.deepEqual(parts('model:claude-sonnet'), ['claude-sonnet', 'anthropic', '1 failed · no price · 1']);
  assert.deepEqual(parts('model:gpt-4o'), ['gpt-4o', 'openai', '≈ $0.00039 · 1']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'true');
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  // A model.
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'false');
  assert.match(get('aiCallsStatus').textContent, / · gpt-4o only/);
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1'], 'choosing it again clears it');
  // A kind.
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  assert.deepEqual(rows(), ['s2']);
  assert.equal(railButtonOf(get, 'kind:tool').attributes['aria-current'], 'true');
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  railButtonOf(get, 'kind:model').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's1']);
  railButtonOf(get, 'kind:model').listeners.get('click')!();
  // Errors only is a check that turns on and off.
  railButtonOf(get, 'errors').listeners.get('click')!();
  assert.deepEqual(rows(), ['s1']);
  assert.equal(railButtonOf(get, 'errors').attributes['aria-pressed'], 'true');
  railButtonOf(get, 'errors').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  assert.equal(railButtonOf(get, 'errors').attributes['aria-pressed'], 'false');
  // All calls clears the model and the kind.
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  railButtonOf(get, 'all').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  railButtonOf(get, 'all').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3', 's2', 's1']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'true');
  // A model and a kind replace each other, since a model's calls are never tool calls.
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  assert.deepEqual(rows(), ['s2']);
  assert.equal(railButtonOf(get, 'model:gpt-4o').attributes['aria-current'], 'false');
  assert.doesNotMatch(get('aiCallsStatus').textContent, /gpt-4o only/);
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(rows(), ['s3']);
  assert.equal(railButtonOf(get, 'kind:tool').attributes['aria-current'], 'false');
  railButtonOf(get, 'all').listeners.get('click')!();
  // A kind whose calls are no longer retained leaves the rail and stops narrowing the list.
  railButtonOf(get, 'kind:tool').listeners.get('click')!();
  const reply = aiCallsReply();
  reply.aiCalls.calls = reply.aiCalls.calls.filter((call) => call.kind !== 'tool');
  reply.aiCalls.total = 2;
  reply.aiCalls.toolCalls = 0;
  receive(reply);
  assert.deepEqual(rows(), ['s3', 's1']);
  assert.equal(railButtonOf(get, 'all').attributes['aria-current'], 'true');
  receive(aiCallsReply());
  // The text filter still works beside the rail.
  get('aiCallsFilter').value = 'get_weather';
  get('aiCallsFilter').listeners.get('input')!();
  assert.deepEqual(rows(), ['s2']);
  assert.match(get('aiCallsStatus').textContent, / · 1 match · /);
  // The filter and the rail narrow together, and a rail choice keeps the filter.
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(rows(), []);
  railButtonOf(get, 'all').listeners.get('click')!();
  assert.deepEqual(rows(), ['s2']);
  get('aiCallsFilter').value = 'GET_weather  agent';
  get('aiCallsFilter').listeners.get('input')!();
  assert.deepEqual(rows(), ['s2'], 'every word matches, whatever its case');
  get('aiCallsFilter').value = '';
  get('aiCallsFilter').listeners.get('input')!();
  // With no calls there is nothing in the rail.
  receive({
    type: 'aiCalls',
    aiCalls: {
      calls: [],
      total: 0,
      modelCalls: 0,
      toolCalls: 0,
      agentRuns: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      models: [],
      tools: [],
    },
  });
  assert.deepEqual(
    get('tabRailList').children.map((child) => child.children[0]?.dataset.railKey),
    ['section:fixes', 'section:sharing', 'section:sessions', 'section:calls'],
    'only the sections',
  );
});

test('choosing a model in the AI calls rail replaces the totals with that model’s', () => {
  const { get } = aiCallsViewer();
  const tiles = () => get('aiCallsTiles').children.map((tile) => tile.children.map((part) => part.textContent));
  assert.deepEqual(
    tiles().map((tile) => tile[0]),
    ['Model calls', 'Tokens', 'Latency', 'Tool calls', 'Cost'],
  );
  railButtonOf(get, 'model:gpt-4o').listeners.get('click')!();
  assert.deepEqual(tiles(), [
    ['gpt-4o', '1', 'calls'],
    ['Tokens', '100 → 20', '50% of input cached'],
    ['Latency', 'p50 900 ms', 'p95 1.10 s'],
    ['Cost', '≈ $0.00039', `At API prices of ${PRICES_AS_OF}`],
  ]);
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  assert.deepEqual(tiles()[0], ['claude-sonnet', '1', '1 failed']);
  assert.deepEqual(tiles()[1], ['Tokens', '100 → 20', 'input → output']);
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  assert.equal(tiles().length, 5, 'clearing the model brings the totals back');
});

test('a conversation shows reasoning, cut parts, tool results, failed tool runs, and the tools on offer', () => {
  const { get, receive } = aiCallsViewer();
  get('aiCallRows').listeners.get('click')!({ target: get('aiCallRows').children[0] });
  const long = 'x'.repeat(700);
  const reply = aiCallReply('s3', ['s3']);
  reply.detail.messages = [
    { role: 'tools', parts: [{ kind: 'tool_definition', name: 'get_weather', value: '{ "type": "object" }' }, {}] },
    { role: 'tools', parts: [{ kind: 'tool_definition', name: 'lookup', value: '{}' }] },
    { role: 'user', parts: [{ kind: 'text', text: 'Paris?', truncated: true }] },
    {
      role: 'assistant',
      parts: [
        { kind: 'reasoning', text: long, truncated: true },
        { kind: 'tool_call', name: 'get_weather', id: 'c1', value: '{}' },
        { kind: 'tool_result', name: 'get_weather', value: '{ "high": 14 }' },
        { kind: 'tool_result', value: '{}' },
        { kind: 'blob', value: 'raw' },
        { kind: 'blob' },
      ],
    },
  ] as never[];
  reply.detail.toolRuns = {
    c1: {
      spanId: 's2',
      tool: 'get_weather',
      durationMs: 180,
      error: true,
      errorMessage: 'timeout',
      result: 'gave up',
      truncated: true,
    },
  } as never;
  receive(reply);
  const [tools, oneTool, user, response] = get('aiCallTranscript').children;
  assert.equal(tools.children[0].children[0].textContent, '2 tools available');
  assert.equal(tools.children[0].children[1].children[0].textContent, 'get_weather');
  assert.equal(tools.children[0].children[2].children[0].textContent, 'tool', 'a tool without a name still shows');
  assert.equal(oneTool.children[0].children[0].textContent, '1 tool available');
  // A text part cut short says so under its text.
  assert.deepEqual(
    user.children[1].children.map((part) => part.textContent),
    ['Paris?', 'Showing the first 16 KB.'],
  );
  const [, reasoning, tool, result, unnamed, other, empty] = response.children;
  assert.equal(reasoning.children[0].textContent, 'Reasoning');
  assert.equal(reasoning.open, false, 'a long part starts collapsed');
  assert.equal(reasoning.children.at(-1)!.textContent, 'Showing the first 16 KB.');
  assert.equal(tool.children[0].textContent, 'Tool call get_weather · failed · 180 ms');
  assert.match(tool.className, /ai-failed/);
  assert.deepEqual(
    tool.children.slice(1).map((part) => part.textContent),
    ['{}', 'Result · timeout', 'gave up', 'Showing the first 16 KB.'],
  );
  assert.equal(result.children[0].textContent, 'Tool result get_weather');
  assert.equal(result.open, true, 'a short part starts open');
  assert.equal(unnamed.children[0].textContent, 'Tool result');
  assert.equal(other.children[0].textContent, 'Part');
  assert.equal(other.open, false, 'a part Logline does not know starts collapsed');
  assert.equal(empty.children[1].textContent, '');
});

test('an AI call no longer retained says so', () => {
  const { get, receive } = aiCallsViewer();
  get('aiCallRows').listeners.get('click')!({ target: get('aiCallRows').children[0] });
  receive({ type: 'aiCall', traceId: 't1', spanId: 's3', detail: undefined });
  assert.equal(get('aiCallStatus').textContent, 'This call is no longer retained.');
});

test('the shown LLM calls ask again as calls arrive, at most every five seconds, and only while shown', () => {
  const t = viewer({}, { snapshot: { aiCalls: { calls: 3, revision: 1 } } });
  const time = clock(t.runtime, t.timers);
  t.get('aiCalls').listeners.get('click')!();
  t.receive(aiCallsReply());
  const asked = () => sent(t.messages).filter((message) => message.type === 'aiCalls').length;
  const snapshot = (revision: number) => () =>
    t.receive({ ...railSnapshot, aiCalls: { calls: 3 + revision, revision } });
  const before = asked();
  assert.equal(time.fireNew(snapshot(2)), 1, 'new calls ask again');
  assert.equal(time.delays.at(-1), 5000, 'asked just now, so it waits the interval out');
  assert.equal(asked(), before + 1);
  t.receive(aiCallsReply());
  assert.equal(time.fireNew(snapshot(2)), 0, 'the same calls ask nothing');
  // A refresh due once another view shows asks nothing.
  const timers = new Set(t.timers.keys());
  snapshot(3)();
  const fire = t.timers.get([...t.timers.keys()].find((key) => !timers.has(key))!)!;
  t.get('logsTab').listeners.get('click')!();
  fire();
  assert.equal(asked(), before + 1, 'leaving the tab cancels the refresh');
});

test('LLM calls show their cost, a model with no price offers to add one, cost: searches, and costs can be off', () => {
  const { get, receive, messages } = aiCallsViewer();
  const rows = () => get('aiCallRows').children;
  assert.equal(get('aiCallsCostHead').hidden, false);
  assert.deepEqual(
    rows().map((row) => row.children.at(-1)?.textContent),
    ['≈ $0.00045', '', 'no price'],
    'a model call has a cost or no price, and a tool call has neither',
  );
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  const cost = get('aiCallsTiles').children.at(-1)!;
  assert.deepEqual(
    cost.children.slice(0, 3).map((part) => part.textContent),
    ['Cost', 'no price', '1 model has no price'],
  );
  const add = cost.children[3];
  assert.equal(add.textContent, 'Add a price');
  get('aiCallsTiles').listeners.get('click')!(clickOn('[data-action="prices"]', add));
  assert.deepEqual(sent(messages).at(-1), { type: 'config', setting: 'logline.aiUsage.prices' });
  railButtonOf(get, 'model:claude-sonnet').listeners.get('click')!();
  const search = (value: string) => {
    get('aiCallsFilter').value = value;
    get('aiCallsFilter').listeners.get('input')!();
    return rows().map((row) => row.dataset.spanId);
  };
  assert.deepEqual(search('cost:>0.0001'), ['s3']);
  assert.deepEqual(search('cost:<0.0001'), []);
  assert.deepEqual(search('cost:0.0003 gpt'), ['s3'], 'a bare amount is at least that much, beside other words');
  search('');
  // The person's price gives the model one, and turning costs off takes them away.
  const snapshot = (pricing: unknown) =>
    receive({ ...railSnapshot, aiCalls: { calls: 3, revision: 1 }, pricing } as never);
  snapshot({ prices: { 'claude-sonnet': { input: 1000, output: 0 } } });
  assert.equal(rows()[2].children.at(-1)?.textContent, '≈ $0.10');
  assert.match(get('aiCallsCostHead').title, /At your prices and discounts/);
  snapshot({ showCost: false });
  assert.equal(get('aiCallsCostHead').hidden, true);
  assert.equal(rows()[0].children.length, 6);
  assert.equal(
    get('aiCallsTiles').children.some((tile) => tile.children[0]?.textContent === 'Cost'),
    false,
  );
});

test('a call without token counts has no cost, not a missing price, and cost: finds only calls that show one', () => {
  const { get, receive } = aiCallsViewer();
  const reply = JSON.parse(JSON.stringify(aiCallsReply()));
  const [first] = reply.aiCalls.calls;
  const spent = { model: 'gpt-4o', inputTokens: 1_000_000, outputTokens: 0 };
  reply.aiCalls.calls = [
    { ...first, ...spent, spanId: 'failed', kind: 'model', inputTokens: undefined, outputTokens: undefined },
    { ...first, ...spent, spanId: 'paid', kind: 'model' },
    { ...first, ...spent, spanId: 'run', kind: 'agent' },
  ];
  receive(reply);
  const rows = () => get('aiCallRows').children;
  assert.deepEqual(
    rows().map((row) => row.children.at(-1)?.textContent),
    ['', '≈ $2.50', ''],
  );
  get('aiCallsFilter').value = 'cost:>0';
  get('aiCallsFilter').listeners.get('input')!();
  assert.deepEqual(
    rows().map((row) => row.dataset.spanId),
    ['paid'],
  );
});
