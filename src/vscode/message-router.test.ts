import assert from 'node:assert/strict';
import test from 'node:test';
import { LogStore } from '../core/log-store';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

// What the router did, in order: notices, links opened, the clipboard, commands, and the services it called.
const calls: { name: string; value?: unknown }[] = [];
let commandConfig: unknown[] = [{ id: 'api', label: 'API', command: 'npm start' }];
const say = (name: string) => async (message: string) => void calls.push({ name, value: message });
const fake = fakeVscode({
  window: {
    showWarningMessage: say('warning'),
    showInformationMessage: say('info'),
    showErrorMessage: say('error'),
  },
  env: {
    openExternal: async (uri: { toString(): string }) => {
      calls.push({ name: 'open', value: uri.toString() });
      return true;
    },
    clipboard: { writeText: async (text: string) => void calls.push({ name: 'clipboard', value: text }) },
  },
  commands: {
    executeCommand: async (name: string, ...args: unknown[]) => {
      calls.push({ name: 'command', value: name });
      if (args.length) calls.push({ name: 'commandArgs', value: args });
    },
  },
});

const { handleMessage } = withVscode(
  fake.vscode,
  () => require('./message-router') as typeof import('./message-router'),
);

function services() {
  const store = new LogStore();
  store.add({
    id: 1,
    serverId: 'api',
    sessionId: 'run',
    level: 'error',
    message: 'failed',
    raw: '{"message":"failed"}',
    isJson: true,
  });
  store.add({
    id: 2,
    serverId: 'browser:localhost:5173',
    level: 'info',
    message: 'GET /api 200',
    stream: 'browser',
    fields: { kind: 'request', url: 'http://localhost:4000/api' },
  });
  const saved = { savedSearches: () => [] } as any;
  const config = { get: (key: string, fallback: unknown) => (key === 'servers' ? commandConfig : fallback) } as any;
  const runner = { run: (...args: unknown[]) => calls.push({ name: 'run', value: args }) } as any;
  const transfer = {
    exportLogs: async (value: unknown) => {
      calls.push({ name: 'export', value });
    },
    exportForAI: async (value: unknown) => {
      calls.push({ name: 'exportForAI', value });
    },
    copyFiltered: async (value: unknown) => {
      calls.push({ name: 'copyFiltered', value });
    },
    exportContext: async (value: unknown) => {
      calls.push({ name: 'exportContext', value });
    },
    importLogs: async () => {
      calls.push({ name: 'import' });
    },
  } as any;
  const searches = {
    saveSearch: (...args: unknown[]) => {
      calls.push({ name: 'saveSearch', value: args });
      return { id: 'saved' };
    },
    deleteSavedSearch: (id: string) => calls.push({ name: 'deleteSavedSearch', value: id }),
    setWatch: (...args: unknown[]) => calls.push({ name: 'setWatch', value: args }),
    savedSearches: () => saved.savedSearches(),
  } as any;
  return {
    store,
    config,
    runner,
    transfer,
    searches,
    snapshot: (request: unknown) => ({ type: 'snapshot', request }),
    clear: () => calls.push({ name: 'clear' }),
    stop: (...args: unknown[]) => calls.push({ name: 'stop', value: args }),
    showGuide: (section: string) => calls.push({ name: 'guide', value: section }),
    agentAccess: {} as any,
    shareWithAgent: async (...args: unknown[]) => {
      calls.push({ name: 'share', value: args });
    },
    stopSharing: () => calls.push({ name: 'stopSharing' }),
    askCopilot: async (anchor?: number) => {
      calls.push({ name: 'copilot', value: anchor });
      return true;
    },
    investigate: async (...args: unknown[]) => {
      calls.push({ name: 'investigate', value: args });
    },
    agentRequest: async (msg: unknown) => {
      calls.push({ name: 'agentRequest', value: msg });
    },
    agentCall: async (...args: unknown[]) => {
      calls.push({ name: 'agentCall', value: args });
    },
    recordRequestDetails: async (url: string) => {
      calls.push({ name: 'requestDetails', value: url });
    },
    toggleTerminalCapture: async (enabled: boolean) => {
      calls.push({ name: 'terminalCapture', value: enabled });
    },
    detailLinks: () => ({ site: 'src/app.ts:4', traceId: 'abc' }),
    openLogSite: async (id: number) => {
      calls.push({ name: 'openLogSite', value: id });
    },
    traceView: (traceId: string) => ({
      traceId,
      durationMs: 0,
      services: [],
      spans: [],
      errors: 0,
      omitted: 0,
      hotspots: [],
      logs: [],
    }),
    toggleOtlp: async (enabled: boolean) => {
      calls.push({ name: 'otlp', value: enabled });
    },
  };
}

test('message router dispatches every public action and preserves normalized inputs', async () => {
  calls.length = 0;
  const service = services();
  const sent: unknown[] = [];
  const requests: unknown[] = [
    { type: 'snapshot', page: 1 },
    { type: 'context', id: 1 },
    { type: 'openSource', id: 99, block: 0, line: 0 },
    { type: 'saveSearch', name: 'Errors', query: 'level:error', levels: ['error'], serverId: 'api' },
    { type: 'deleteSavedSearch', id: 'saved' },
    { type: 'watchSavedSearch', id: 'saved', watch: true },
    { type: 'watchSavedSearch', id: 'saved', watch: false },
    { type: 'watchSavedSearch', watch: true },
    { type: 'autocomplete', input: 'sta', serverId: 'api' },
    { type: 'analysis', query: 'failed' },
    { type: 'export', query: 'failed' },
    { type: 'exportForAI' },
    { type: 'copyFiltered', serverId: 'api' },
    { type: 'exportContext', ids: [1, 99] },
    { type: 'shareWithAgent', sourceIds: ['api'], anchor: 1, sessionIds: ['run'], chooseRuns: true },
    { type: 'stopSharing' },
    { type: 'askCopilot', anchor: 1 },
    { type: 'shareEvent', id: 1 },
    { type: 'recordRequestDetails', id: 2 },
    { type: 'recordRequestDetails', id: 1 },
    { type: 'investigate', id: 1, query: 'message:"boom"', from: 'analyze' },
    { type: 'askAgent', workflow: 'triage' },
    { type: 'sendEvents', ids: [1] },
    { type: 'copyEvents', ids: [1] },
    { type: 'fixAction', id: '1', action: 'dismiss' },
    { type: 'agentCall', id: 2, action: 'terminal' },
    { type: 'toggleTerminalCapture', enabled: true },
    { type: 'showGuide', section: 'whatsNew' },
    { type: 'import' },
    { type: 'details', id: 1, target: 'context' },
    { type: 'copy', id: 1 },
    { type: 'clear' },
    { type: 'stop', serverId: 'api', sessionId: 'run' },
    { type: 'config' },
    { type: 'manageServers' },
    { type: 'openBrowser' },
    { type: 'openLogSite', id: 1 },
    { type: 'openLogSite', id: -1 },
    { type: 'trace', traceId: 'ABC123' },
    { type: 'trace', traceId: '../etc' },
    { type: 'toggleOtlp', enabled: true },
  ];
  for (const request of requests) await handleMessage(service as any, (message) => sent.push(message), request);
  assert.ok(sent.some((message) => (message as any).type === 'snapshot'));
  assert.ok(sent.some((message) => (message as any).type === 'context' && (message as any).id === 1));
  assert.ok(
    sent.some(
      (message) =>
        (message as any).type === 'details' &&
        (message as any).target === 'context' &&
        (message as any).site === 'src/app.ts:4',
    ),
  );
  assert.deepEqual(
    calls.filter((call) => call.name === 'openLogSite').map((call) => call.value),
    [1],
  );
  // A request asks for its own origin; an event without an address asks for none.
  assert.deepEqual(
    calls.filter((call) => call.name === 'requestDetails').map((call) => call.value),
    ['http://localhost:4000/api'],
  );
  assert.deepEqual(
    sent.filter((message) => (message as any).type === 'trace').map((message) => (message as any).trace.traceId),
    ['ABC123'],
  );
  assert.deepEqual(
    calls.filter((call) => call.name === 'otlp').map((call) => call.value),
    [true],
  );
  assert.deepEqual(
    calls.filter((call) => call.name === 'investigate').map((call) => call.value),
    [[1, 'message:"boom"', 'analyze']],
  );
  assert.deepEqual(
    calls.filter((call) => call.name === 'agentCall').map((call) => call.value),
    [[2, 'terminal']],
  );
  assert.deepEqual(
    calls.filter((call) => call.name === 'agentRequest').map((call) => (call.value as { type: string }).type),
    ['askAgent', 'sendEvents', 'copyEvents', 'fixAction'],
  );
  assert.deepEqual(
    calls.filter((call) => call.name === 'setWatch').map((call) => call.value),
    [
      ['saved', true],
      ['saved', false],
    ],
    'a watch request without an id is dropped',
  );
  for (const name of [
    'saveSearch',
    'deleteSavedSearch',
    'setWatch',
    'export',
    'exportForAI',
    'copyFiltered',
    'exportContext',
    'share',
    'stopSharing',
    'copilot',
    'investigate',
    'terminalCapture',
    'guide',
    'import',
    'clipboard',
    'clear',
    'stop',
    'command',
  ])
    assert.ok(
      calls.some((call) => call.name === name),
      `missing routed action ${name}`,
    );
  assert.equal(fake.vscode.workspace.isTrusted, true);
});

test('message router follows a file or a system log through its command', async () => {
  calls.length = 0;
  await handleMessage(services() as any, () => undefined, { type: 'followFile', path: 'ignored' });
  await handleMessage(services() as any, () => undefined, { type: 'followSystemLog' });
  await handleMessage(services() as any, () => undefined, { type: 'followDocker' });
  await handleMessage(services() as any, () => undefined, { type: 'followKubernetes' });
  assert.deepEqual(
    calls.filter((call) => call.name === 'command').map((call) => call.value),
    ['logline.followFile', 'logline.followSystemLog', 'logline.followDocker', 'logline.followKubernetes'],
  );
  assert.equal(
    calls.some((call) => call.name === 'commandArgs'),
    false,
  );
});

test('message router enforces workspace trust for run and ignores malformed requests', async () => {
  calls.length = 0;
  const service = services();
  fake.workspace.trusted = false;
  await handleMessage(service as any, () => undefined, { type: 'run', serverId: 'api' });
  assert.ok(calls.some((call) => call.name === 'warning'));
  assert.equal(
    calls.some((call) => call.name === 'run'),
    false,
  );
  await handleMessage(service as any, () => undefined, { type: 'run', serverId: 'api', command: 'rm -rf /' });
  await handleMessage(service as any, () => undefined, { type: 'unknown' });
  assert.equal(calls.filter((call) => call.name === 'warning').length, 2);
  fake.workspace.trusted = true;
});

test('message router correlates snapshot failures to the requesting view', async () => {
  const service = services();
  service.snapshot = () => {
    throw new Error('snapshot unavailable');
  };
  const sent: unknown[] = [];
  await handleMessage(service as any, (message) => sent.push(message), { type: 'snapshot', requestId: 7 });
  assert.deepEqual(sent, [{ type: 'snapshotError', requestId: 7, message: 'snapshot unavailable' }]);
});

test('message router removes a source, asks before removing a connection, and opens a named setting', async () => {
  calls.length = 0;
  const service = {
    ...services(),
    removeSource: (serverId: string) => {
      calls.push({ name: 'removeSource', value: serverId });
      return Promise.resolve(3);
    },
    removeRun: (sessionId: string) => {
      calls.push({ name: 'removeRun', value: sessionId });
      return 1;
    },
    removeFinishedRuns: (serverId: string) => {
      calls.push({ name: 'removeFinishedRuns', value: serverId });
      return 2;
    },
    reloadAgentSessions: (serverId?: string, sessionId?: string) => {
      calls.push({ name: 'reloadAgentSessions', value: [serverId, sessionId] });
      return 1;
    },
    connectAgent: async (agent?: string) => {
      calls.push({ name: 'connectAgent', value: agent });
    },
    connections: {
      remove: async (id: string) => {
        calls.push({ name: 'removeConnection', value: id });
      },
    },
  };
  for (const request of [
    { type: 'removeSource', serverId: 'api' },
    { type: 'removeSource' },
    { type: 'removeRun', sessionId: 'run-1' },
    { type: 'removeRun' },
    { type: 'removeFinishedRuns', serverId: 'conn:dd' },
    { type: 'reloadAgentSessions', sessionId: 'run-2' },
    { type: 'reloadAgentSessions', serverId: 'agent:codex' },
    { type: 'reloadAgentSessions' },
    { type: 'removeConnection', connectionId: 'prod' },
    { type: 'connectAgent', agent: 'claude' },
    { type: 'config', setting: 'logline.maxMemoryMb' },
  ])
    await handleMessage(service as any, () => undefined, request);
  assert.deepEqual(
    calls.filter((call) => call.name !== 'command').map((call) => [call.name, call.value]),
    [
      ['removeSource', 'api'],
      ['removeRun', 'run-1'],
      ['removeFinishedRuns', 'conn:dd'],
      ['reloadAgentSessions', [undefined, 'run-2']],
      ['reloadAgentSessions', ['agent:codex', undefined]],
      ['reloadAgentSessions', [undefined, undefined]],
      ['removeConnection', 'prod'],
      ['connectAgent', 'claude'],
      ['commandArgs', ['logline.maxMemoryMb']],
    ],
  );
});

test('message router passes a Datadog query typed as is, and answers with the services of a connection', async () => {
  const seen: unknown[][] = [];
  const service = {
    ...services(),
    connections: {
      fetch: async (...args: unknown[]) => void seen.push(['fetch', ...args]),
      tail: async (...args: unknown[]) => void seen.push(['tail', ...args]),
      services: async (id: string, range: string) => ({ services: [{ name: `${id}-api`, count: 3 }], range }),
    },
  };
  const sent: unknown[] = [];
  for (const request of [
    { type: 'connectionFetch', connectionId: 'prod', query: 'x', range: '1h', native: 'service:a' },
    { type: 'connectionTail', connectionId: 'prod', query: 'x', enabled: true, native: 'service:a' },
    { type: 'connectionServices', connectionId: 'prod', range: '4h' },
  ])
    await handleMessage(service as any, (message) => sent.push(message), request);
  assert.deepEqual(seen, [
    ['fetch', 'prod', 'x', '1h', undefined, 'service:a'],
    ['tail', 'prod', 'x', true, 'service:a'],
  ]);
  assert.deepEqual(sent, [
    { type: 'connectionServices', connectionId: 'prod', range: '4h', services: [{ name: 'prod-api', count: 3 }] },
  ]);
});

test('message router counts views and how they opened, Analyze and row actions, exports for AI, finding votes, and how a tour ended', async () => {
  const service = services() as any;
  const counted: unknown[] = [];
  service.usage = {
    view: (view: string, from?: string) => counted.push(['view', view, from]),
    panelAction: (action: string) => counted.push(['action', action]),
    record: (event: string, properties?: unknown) => counted.push([event, properties]),
    findingHelpful: (code: string, helpful: boolean) => counted.push(['vote', code, helpful]),
    timed: (op: string, ms: number, events: number) =>
      counted.push(['timed', op, typeof ms === 'number' && ms >= 0, typeof events]),
  };
  service.requestList = () => ({ operations: [], operationTotal: 0, requests: [], total: 0, withSpans: 0 });
  service.metricList = () => [];
  service.traceView = () => ({ traceId: 't', spans: [] });
  service.connections = { fetch: async () => undefined };
  const send = () => undefined;
  for (const message of [
    // The panel says which tab it shows; loading the tab's data is not counted as opening it again.
    { type: 'viewOpened', view: 'traces', from: 'tab' },
    { type: 'traces' },
    { type: 'viewOpened', view: 'analysis', from: 'somewhere' },
    { type: 'viewOpened', view: 'secret-view', from: 'tab' },
    // One trace opens beside its list, which only the host hears of.
    { type: 'trace', traceId: 't' },
    { type: 'panelAction', action: 'analyze_zoom' },
    { type: 'panelAction', action: 'pin_event' },
    { type: 'panelAction', action: 'delete_everything' },
    // Fetching a connection's logs is an action, not opening the Connection tab.
    { type: 'connectionFetch', connectionId: 'prod', query: 'x', range: '1h' },
    { type: 'saveParser', rule: { name: 'acme-billing', pattern: '(?<amount>\\d+)' } },
    { type: 'exportForAI', query: 'level:error' },
    { type: 'doctorFeedback', code: 'noisy', helpful: true },
    { type: 'doctorFeedback', code: 'noisy' },
    { type: 'tourEnded', finished: false },
    { type: 'panelError' },
    { type: 'panelError', kind: 'TypeError', rejected: false, line: 2, column: 4518, view: 'analysis' },
    { type: 'panelError', view: 'secret-view' },
  ])
    await handleMessage(service, send, message);
  assert.deepEqual(counted, [
    ['view', 'traces', 'tab'],
    // The trace list reads many events, so how long it took is timed, with how many events the store held.
    ['timed', 'traces', true, 'number'],
    // A way of opening the panel does not name is counted as another.
    ['view', 'analysis', 'other'],
    ['view', 'trace', undefined],
    ['timed', 'trace', true, 'number'],
    ['action', 'analyze_zoom'],
    ['action', 'pin_event'],
    ['action', 'connection_fetch'],
    ['action', 'save_parser'],
    ['exported_for_ai', undefined],
    ['vote', 'noisy', true],
    ['tour', { step: 'skipped' }],
    // A failure in the panel's own script is counted by its type, where in viewer.js, and the tab shown; never its
    // message.
    ['error', { area: 'panel', code: 'script_failed' }],
    [
      'error',
      {
        area: 'panel',
        code: 'script_failed',
        kind: 'TypeError',
        rejected: false,
        line: 2,
        column: 4518,
        view: 'analysis',
      },
    ],
    ['error', { area: 'panel', code: 'script_failed' }],
  ]);
});

test('the More actions menu suggests a feature and votes through the same commands as the Command Palette', async () => {
  calls.length = 0;
  for (const type of ['suggestFeature', 'voteOnNext'])
    await handleMessage(services() as any, () => undefined, { type });
  assert.deepEqual(
    calls.filter((call) => call.name === 'command').map((call) => call.value),
    ['logline.suggestFeature', 'logline.voteOnNext'],
  );
});

test('Open side bar at the end of the tour focuses the Run view', async () => {
  calls.length = 0;
  await handleMessage(services() as any, () => undefined, { type: 'showSideBar' });
  assert.deepEqual(
    calls.filter((call) => call.name === 'command').map((call) => call.value),
    ['logline.run.focus'],
  );
});

test('About Logline in More actions runs the same command as the Command Palette', async () => {
  calls.length = 0;
  await handleMessage(services() as any, () => undefined, { type: 'showAbout' });
  assert.deepEqual(
    calls.filter((call) => call.name === 'command').map((call) => call.value),
    ['logline.about'],
  );
});

test('a button in the About dialog opens its page, the release notes, or copies the details', async () => {
  const info = { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin arm64 25.0.0' };
  calls.length = 0;
  await handleMessage(services() as any, () => undefined, { type: 'aboutAction', action: 'author' });
  await handleMessage(services() as any, () => undefined, { type: 'aboutAction', action: 'whatsNew' });
  await handleMessage({ ...services(), about: () => info } as any, () => undefined, {
    type: 'aboutAction',
    action: 'copy',
  });
  assert.deepEqual(
    calls.map(({ name, value }) => [name, value]),
    [
      ['open', 'https://github.com/SurjeetBanga'],
      ['command', 'logline.showWhatsNew'],
      ['clipboard', 'Logline 1.20.0\nVisual Studio Code 1.99.0\nDarwin arm64 25.0.0'],
      ['info', 'Copied Logline version details.'],
    ],
  );
});

test('the feedback form’s request is sent, and its result goes back to the panel', async () => {
  const service = services() as any;
  const asked: unknown[] = [];
  service.feedback = async (request: unknown) => {
    asked.push(request);
    return { ok: true, via: 'posthog' };
  };
  const sent: unknown[] = [];
  const send = (message: unknown) => void sent.push(message);
  await handleMessage(service, send, {
    type: 'feedbackSend',
    mode: 'vote',
    picks: ['Deeper agent investigations', 42],
  });
  assert.deepEqual(asked, [{ mode: 'vote', picks: ['Deeper agent investigations'], github: false }]);
  assert.deepEqual(sent, [{ type: 'feedbackResult', ok: true, via: 'posthog' }]);
  await handleMessage(service, send, { type: 'feedbackSend', mode: 'suggest', text: '' });
  await handleMessage(service, send, { type: 'feedbackSend', mode: 'other' });
  assert.equal(asked.length, 1, 'malformed requests are ignored');

  // The form's preview of a suggestion is scrubbed here, as it will be when sent.
  sent.length = 0;
  const email = ['someone', 'example.com'].join('@');
  await handleMessage(service, send, { type: 'feedbackPreview', text: `Mail ${email}` });
  assert.deepEqual(sent, [{ type: 'feedbackPreview', text: `Mail ${email}`, sent: 'Mail [EMAIL]' }]);
});

test('what someone does in the panel is counted by name, and a welcome choice and panel width reach usage counts', async () => {
  const actions: string[] = [];
  const recorded: unknown[][] = [];
  const widths: number[] = [];
  const usage = {
    view() {},
    findingHelpful() {},
    record: (...args: unknown[]) => recorded.push(args),
    panelAction: (action: string) => actions.push(action),
    panelSize: (width: number) => widths.push(width),
    timed() {},
  };
  const base = services() as any;
  const target = { ...(base.services ?? base), usage, agentCall: async () => {} };
  await handleMessage(target, () => {}, { type: 'details', id: 1 });
  await handleMessage(target, () => {}, { type: 'copy', id: 1 });
  await handleMessage(target, () => {}, { type: 'autocomplete', input: 'le' });
  await handleMessage(target, () => {}, { type: 'onboardingSeen', choice: 'capture' });
  await handleMessage(target, () => {}, { type: 'onboardingSeen', offer: 'tour' });
  await handleMessage(target, () => {}, { type: 'panelSize', width: 640 });
  await handleMessage(target, () => {}, { type: 'agentCall', id: 1, action: 'transcript' });
  for (const action of ['show', 'changes', 'dismiss', 'again'])
    await handleMessage(target, () => {}, { type: 'fixAction', id: 'f1', action });
  await handleMessage(target, () => {}, { type: 'showSideBar' });
  assert.deepEqual(
    actions,
    ['inspect_event', 'copy_event', 'agent_transcript', 'fix_show', 'fix_review', 'fix_dismiss', 'tour_side_bar'],
    'typing in the search box is not an action, and Send back counts as handing the error over again',
  );
  assert.deepEqual(recorded, [
    ['welcome', { choice: 'capture' }],
    ['tour_offer', { choice: 'tour' }],
  ]);
  assert.deepEqual(widths, [640]);
});

test('the Update button reaches the update check', async () => {
  let pressed = 0;
  const base = services() as any;
  const target = { ...(base.services ?? base), installUpdate: async () => void pressed++ };
  await handleMessage(target, () => {}, { type: 'installUpdate' });
  assert.equal(pressed, 1);
});

test('a view request that fails on the host answers with a view error, and analysis echoes its request id', async () => {
  const base = services() as any;
  const failing = {
    ...base,
    store: {
      analysis: () => {
        throw new Error('analysis broke');
      },
    },
    requestList: () => {
      throw new Error('list broke');
    },
    traceView: () => {
      throw new Error('trace broke');
    },
    traceViews: {
      serviceMap: () => {
        throw new Error('map broke');
      },
      flameGraph: () => {
        throw new Error('graph broke');
      },
      compareTraces: () => {
        throw new Error('comparison broke');
      },
    },
    spanDetail: () => {
      throw new Error('span broke');
    },
  };
  const sent: unknown[] = [];
  const send = (message: unknown) => sent.push(message);
  await handleMessage(failing, send, { type: 'analysis', requestId: 4 });
  await handleMessage(failing, send, { type: 'traces' });
  await handleMessage(failing, send, { type: 'trace', traceId: 'ABC' });
  await handleMessage(failing, send, { type: 'span', traceId: 'ABC', spanId: 'DEF' });
  await handleMessage(failing, send, { type: 'trace', traceId: 'Req_1', by: 'requestId' });
  await handleMessage(failing, send, { type: 'serviceMap', requestId: 3 });
  await handleMessage(failing, send, { type: 'flameGraph', traceId: 'ABC' });
  await handleMessage(failing, send, { type: 'compareTraces', a: 'ABC', b: 'DEF' });
  assert.deepEqual(sent, [
    { type: 'viewError', view: 'analysis', requestId: 4, message: 'analysis broke' },
    { type: 'viewError', view: 'traces', message: 'list broke' },
    { type: 'viewError', view: 'trace', traceId: 'abc', message: 'trace broke' },
    { type: 'viewError', view: 'span', traceId: 'abc', spanId: 'def', message: 'span broke' },
    { type: 'viewError', view: 'trace', traceId: 'Req_1', message: 'trace broke' },
    { type: 'viewError', view: 'serviceMap', requestId: 3, message: 'map broke' },
    { type: 'viewError', view: 'flameGraph', traceId: 'abc', message: 'graph broke' },
    { type: 'viewError', view: 'compareTraces', traceId: 'def', message: 'comparison broke' },
  ]);
  const answered: any[] = [];
  await handleMessage(base, (message) => answered.push(message), { type: 'analysis', requestId: 9, query: 'failed' });
  await handleMessage(base, (message) => answered.push(message), { type: 'analysis' });
  assert.deepEqual(
    answered.map((message) => [message.type, message.requestId]),
    [
      ['analysis', 9],
      ['analysis', undefined],
    ],
  );
});

test('requests behind a part of the service map are listed with the map’s filter, and the answer names the part', async () => {
  const asked: unknown[] = [];
  const sent: any[] = [];
  const list = { operations: [], operationTotal: 0, requests: [], total: 0, withSpans: 0 };
  const base: any = { ...(services() as any), requestList: (...args: unknown[]) => (asked.push(args), list) };
  const through = { from: 'service:web', to: 'service:api', query: 'level:error' };
  await handleMessage(base, (message) => sent.push(message), { type: 'traces', through });
  await handleMessage(base, (message) => sent.push(message), { type: 'traces', operation: 'GET /x' });
  assert.deepEqual(asked, [
    [undefined, through],
    ['GET /x', undefined],
  ]);
  assert.deepEqual(sent, [
    { type: 'traces', ...list, through: { from: 'service:web', to: 'service:api' } },
    { type: 'traces', ...list, operation: 'GET /x' },
  ]);
});

test('trace view requests are answered with their type, the map with its request id', async () => {
  const asked: unknown[] = [];
  const service = {
    ...services(),
    traceViews: {
      serviceMap: (scope: unknown) => (asked.push(scope), 'map'),
      flameGraph: (traceId: string) => (asked.push(traceId), 'graph'),
      compareTraces: (...traces: string[]) => (asked.push(traces), 'comparison'),
      compareCandidates: (traceId: string) => (asked.push(traceId), { traceId, total: 0, candidates: [] }),
    },
  };
  const sent: unknown[] = [];
  for (const request of [
    { type: 'serviceMap', query: 'status:500', requestId: 2 },
    { type: 'serviceMap' },
    { type: 'flameGraph', traceId: 'abc' },
    { type: 'flameGraph', traceId: '../x' },
    { type: 'compareTraces', a: 'abc', b: 'def' },
    { type: 'compareCandidates', traceId: 'abc' },
  ])
    await handleMessage(service as any, (message) => sent.push(message), request);
  assert.deepEqual(asked, [{ query: 'status:500' }, {}, 'abc', ['abc', 'def'], 'abc']);
  assert.deepEqual(sent, [
    { type: 'serviceMap', requestId: 2, map: 'map' },
    { type: 'serviceMap', map: 'map' },
    { type: 'flameGraph', graph: 'graph' },
    { type: 'compareTraces', comparison: 'comparison' },
    { type: 'compareCandidates', traceId: 'abc', total: 0, candidates: [] },
  ]);
});

test('a span request reads the span, and copying one is routed and counted', async () => {
  calls.length = 0;
  const actions: string[] = [];
  const detail = { traceId: 'abc', spanId: 'def', attributes: {}, events: [] };
  const lookups: unknown[][] = [];
  const target = {
    ...(services() as any),
    usage: {
      view() {},
      record() {},
      panelAction: (action: string) => actions.push(action),
      panelSize() {},
      timed() {},
    },
    spanDetail: (...args: unknown[]) => {
      lookups.push(args);
      return args[1] === 'def' ? detail : undefined;
    },
    copySpan: async (...args: unknown[]) => {
      calls.push({ name: 'copySpan', value: args });
    },
  };
  const sent: unknown[] = [];
  const send = (message: unknown) => sent.push(message);
  await handleMessage(target, send, { type: 'span', traceId: 'ABC', spanId: 'DEF' });
  await handleMessage(target, send, { type: 'span', traceId: 'abc', spanId: 'gone' });
  await handleMessage(target, send, { type: 'span', traceId: 'abc', spanId: '../x' });
  assert.deepEqual(sent, [
    { type: 'span', traceId: 'abc', spanId: 'def', detail },
    { type: 'span', traceId: 'abc', spanId: 'gone', detail: undefined },
  ]);
  assert.deepEqual(lookups, [
    ['abc', 'def'],
    ['abc', 'gone'],
  ]);
  await handleMessage(target, send, { type: 'copySpan', traceId: 'abc' });
  await handleMessage(target, send, { type: 'copySpan', traceId: 'abc', spanId: 'def', whole: true });
  assert.deepEqual(
    calls.filter((call) => call.name === 'copySpan').map((call) => call.value),
    [
      ['abc', undefined, undefined],
      ['abc', 'def', true],
    ],
  );
  assert.deepEqual(actions, ['copy_span', 'copy_span']);
});

test('the rail’s offer of an agent’s sessions reaches the window, and a malformed one is ignored', async () => {
  const hints: unknown[][] = [];
  const service = { ...services(), agentHint: async (...args: unknown[]) => void hints.push(args) };
  await handleMessage(service as any, () => undefined, { type: 'agentHint', action: 'show', agent: 'claude-code' });
  await handleMessage(service as any, () => undefined, { type: 'agentHint', action: 'dismiss', agent: 'codex' });
  await handleMessage(service as any, () => undefined, { type: 'agentHint', action: 'show', agent: 'copilot' });
  await handleMessage(service as any, () => undefined, { type: 'agentHint', action: 'show', agent: 'cursor' });
  await handleMessage(service as any, () => undefined, { type: 'agentHint', action: 'delete', agent: 'codex' });
  assert.deepEqual(hints, [
    ['show', 'claude-code'],
    ['dismiss', 'codex'],
    ['show', 'copilot'],
  ]);
});

test('Add logs › Show agent sessions reaches the window and is counted as a way in', async () => {
  let shown = 0;
  const entries: unknown[] = [];
  const service = {
    ...services(),
    showAgentSessions: async () => void shown++,
    usage: { record: (name: string, props: unknown) => void entries.push([name, props]) },
  };
  await handleMessage(service as any, () => undefined, { type: 'showAgentSessions' });
  assert.equal(shown, 1);
  assert.deepEqual(entries, [['entry', { from: 'add_menu' }]]);
});

test('a summary request answers with its groups, or with why the search has none', async () => {
  const base: any = services();
  const sent: any[] = [];
  const ask = (request: object) =>
    handleMessage(base, (message) => sent.push(message), { type: 'aggregate', ...request });
  await ask({ requestId: 1, query: 'failed | count by server, level' });
  await ask({ requestId: 2, query: '| median(durationMs)' });
  await ask({ requestId: 3, query: 'failed' });
  assert.deepEqual(
    sent.map(({ type, requestId, error }) => [type, requestId, error]),
    [
      ['aggregate', 1, undefined],
      ['aggregate', 2, 'Unknown function "median". Use count, sum, avg, min, max, p50, p95, or p99.'],
      ['aggregate', 3, 'End the search with a summary, such as | count by service.'],
    ],
  );
  assert.equal(sent[0].result.stage.text, 'count by server, level');
  assert.ok(sent[0].result.matched > 0);
});
