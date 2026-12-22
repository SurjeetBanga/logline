// Messages the extension host sends the Logs panel, shared by the panel's browser tests.

export const snapshot = {
  type: 'snapshot',
  generation: 1,
  newest: 20,
  total: 600,
  retained: 600,
  discarded: 0,
  bytes: 60000,
  maxBytes: 262144000,
  truncated: 0,
  columns: [],
  columnFields: [],
  fields: ['service'],
  // More than one page, so the pager's arrows are in use.
  page: 0,
  pages: 3,
  matched: 600,
  events: Array.from({ length: 20 }, (_, index) => ({
    id: 20 - index,
    message: `GET /api/items/${index} 200`,
    level: index % 5 ? 'info' : 'error',
    timestamp: '12:00:00',
    stream: 'stdout',
    serverId: 'api',
    sessionId: 'run',
    fields: { service: 'api' },
  })),
  servers: [{ id: 'api', label: 'API', status: 'running', activeSessions: 1, configured: true, canStop: true }],
  sessions: [{ id: 'run', serverId: 'api', server: 'API', command: 'npm start', status: 'running', startedAt: 1 }],
  connections: [{ id: 'app', label: 'App DB', type: 'postgres', watching: [] }],
};

const operationStat = (name: string, count: number, errors: number, p50: number, p95: number, share: number) => ({
  operation: name,
  count,
  errors,
  p50,
  p95,
  totalMs: share * 10000,
  share,
  status: { ok: count - errors, client: 0, server: errors },
});

export const traces = {
  type: 'traces',
  operations: [
    operationStat('GET /orders/*', 412, 3, 36, 118, 0.49),
    operationStat('POST /checkout', 188, 12, 142, 611, 0.22),
    operationStat('GET /health', 164, 0, 3, 6, 0.19),
  ],
  operationTotal: 3,
  requests: [
    {
      traceId: 'f1',
      operation: 'POST /checkout',
      name: 'POST /checkout',
      service: 'api',
      services: ['api', 'payments'],
      startMs: 1000,
      durationMs: 120,
      status: 500,
      spans: 3,
      logs: 4,
      errors: 1,
    },
    {
      requestId: 'req_7c1a',
      operation: 'POST /checkout',
      name: 'POST /checkout',
      service: 'api',
      services: ['api'],
      startMs: 900,
      durationMs: 182,
      status: 200,
      spans: 0,
      logs: 5,
      errors: 0,
    },
  ],
  total: 2,
  withSpans: 1,
};

const span = (spanId: string, name: string, depth: number, extra: Record<string, unknown> = {}) => ({
  spanId,
  name,
  service: 'api',
  kind: 'server',
  offsetMs: depth * 12,
  durationMs: 120 - depth * 25,
  selfMs: 30,
  depth,
  error: false,
  critical: depth < 2,
  attributes: { 'http.route': '/checkout' },
  events: [],
  ...extra,
});

export const traceDetail = {
  type: 'trace',
  trace: {
    traceId: 'f1',
    durationMs: 120,
    services: ['api', 'payments', 'db'],
    errors: 1,
    omitted: 0,
    hotspots: [{ service: 'api', name: 'POST /checkout', count: 1, selfMs: 80, share: 0.66, errors: 0 }],
    spans: [
      span('a', 'POST /checkout', 0),
      span('b', 'charge card', 1, {
        service: 'payments',
        kind: 'client',
        error: true,
        critical: false,
        statusMessage: 'declined: the card issuer refused the charge and asked for another payment method',
      }),
      span('c', 'SELECT orders WHERE customer_id = $1 AND created_at > now() - interval', 2, {
        service: 'db',
        kind: 'client',
      }),
      span('d', 'render receipt', 1, { critical: false }),
      span('e', 'send confirmation email through the mail provider', 2, { critical: false }),
      span('f', 'audit', 1, { critical: false }),
    ],
    logs: [{ id: 7, level: 'warn', message: 'slow query', offsetMs: 12, spanId: 'b', server: 'OTel · payments' }],
  },
};

/** What the host answers for span `b`: many attributes, one value far wider than the panel, and two events. */
export const spanDetail = {
  type: 'span',
  traceId: 'f1',
  spanId: 'b',
  detail: {
    traceId: 'f1',
    spanId: 'b',
    parentSpanId: 'a',
    name: 'charge card',
    service: 'payments',
    kind: 'client',
    scope: '@opentelemetry/instrumentation-http',
    startMs: 1020,
    durationMs: 95,
    selfMs: 30,
    error: true,
    statusMessage: 'declined: the card issuer refused the charge and asked for another payment method',
    attributes: {
      'http.request.method': 'POST',
      'http.route': '/v1/charges',
      'http.response.status_code': 402,
      'url.full': `https://payments.example.com/v1/charges?${'customer=cus_0123456789&'.repeat(12)}`,
      'server.address': 'payments.example.com',
      'server.port': 443,
      'user_agent.original': 'node-fetch/3.3.2 (+https://github.com/node-fetch/node-fetch)',
      'db.statement': `INSERT INTO charges (${'column_name, '.repeat(40)}id) VALUES (1)`,
      retry: true,
      'net.peer.name': 'payments.internal',
    },
    events: [
      { offsetMs: 40, name: 'retry', attributes: { attempt: 2, reason: 'timeout' } },
      {
        offsetMs: 90,
        name: 'exception',
        attributes: { 'exception.type': 'CardDeclined', 'exception.message': 'declined '.repeat(30) },
      },
    ],
  },
};

const buckets = 24;
const from = Date.UTC(2026, 10, 4, 12, 0);

/** A populated Analyze view: every chart, with long error messages and plenty of values. */
export const analysis = {
  type: 'analysis',
  requestId: 1,
  analysis: {
    rate: Array.from({ length: buckets }, (_, bucket) => ({
      bucket,
      count: 20 + ((bucket * 7) % 30),
      anomalous: bucket === 17,
    })),
    errors: Array.from({ length: buckets }, (_, bucket) => ({
      bucket,
      count: bucket % 5 === 0 ? 6 : 1,
      anomalous: bucket === 17,
    })),
    warnings: Array.from({ length: buckets }, (_, bucket) => ({ bucket, count: bucket % 3 })),
    latency: Array.from({ length: buckets }, (_, bucket) => ({
      bucket,
      average: 80 + bucket * 3,
      p95: 200 + bucket * 9,
      count: 12,
      anomalous: bucket === 20,
    })),
    statusCodes: [
      { code: '200', count: 480 },
      { code: '404', count: 31 },
      { code: '500', count: 12 },
      { code: '503', count: 3 },
    ],
    errorGroups: [
      {
        key: 'chargefailed@/work/billing/charge.ts:55',
        message: `ChargeFailed: the card issuer refused the charge ${'and asked for another payment method '.repeat(4)}`,
        count: 9,
        sampleIds: [3],
        location: '/work/billing/charge.ts:55',
        trend: [0, 1, 0, 2, 1, 0, 3, 1, 0, 1],
        isNew: true,
        query: 'message:"ChargeFailed"',
      },
      {
        key: 'timeout',
        message: 'Error: upstream timeout after 30000 ms calling https://inventory.internal/api/v2/reservations',
        count: 4,
        sampleIds: [5],
        trend: [1, 0, 0, 0, 1, 0, 1, 0, 0, 1],
        query: 'message:"upstream timeout"',
      },
    ],
    patterns: Array.from({ length: 6 }, (_, index) => ({
      key: `pattern ${index}`,
      message: `GET /api/items/${index} responded in ${index * 12} ms for a customer on a very long route`,
      pattern: 'GET /api/items/* responded in * ms for a customer on a very long route',
      level: index === 0 ? 'error' : 'info',
      count: 300 - index * 40,
      sampleIds: [index + 1],
      trend: [1, 3, 2, 4, 3, 5, 4, 3, 2, 3],
      isNew: index === 1,
      query: 'message:"responded in"',
    })),
    range: { from, to: from + buckets * 60000 },
    summary: { events: 526, errors: 42, sources: 2, outside: 0, latency: { p50: 120, p95: 410, p99: 880, count: 288 } },
    topValues: [
      {
        field: 'service',
        label: 'Service',
        total: 526,
        values: [
          { value: 'api', count: 400 },
          { value: 'a-service-with-a-name-long-enough-to-need-truncating', count: 90 },
          { value: 'worker', count: 36 },
        ],
      },
      {
        field: 'level',
        label: 'Level',
        total: 526,
        values: [
          { value: 'info', count: 480 },
          { value: 'error', count: 42 },
        ],
      },
    ],
  },
};

export const aiCall = {
  traceId: 't1',
  spanId: 's1',
  kind: 'model',
  operation: 'chat',
  name: 'chat gpt-4o',
  service: 'agent',
  startMs: 0,
  durationMs: 1200,
  error: false,
  hasContent: true,
  model: 'gpt-4o',
  inputTokens: 100,
  outputTokens: 20,
};
export const aiCalls = {
  type: 'aiCalls',
  aiCalls: {
    calls: [aiCall, { ...aiCall, spanId: 's2', kind: 'tool', tool: 'get_weather', model: undefined }],
    total: 2,
    modelCalls: 1,
    toolCalls: 1,
    agentRuns: 0,
    errors: 0,
    inputTokens: 100,
    outputTokens: 20,
    cachedTokens: 0,
    p50Ms: 1200,
    p95Ms: 1200,
    models: [
      {
        model: 'gpt-4o',
        provider: 'openai',
        calls: 1,
        errors: 0,
        inputTokens: 100,
        outputTokens: 20,
        cachedTokens: 0,
        p50Ms: 1200,
        p95Ms: 1200,
      },
    ],
    tools: [{ tool: 'get_weather', calls: 1, errors: 0, p95Ms: 180 }],
  },
};
// The AI tab: three fixes, a share Claude Code reads, and two agent sessions. Times are fixed, so pictures repeat.
const handedAt = Date.UTC(2026, 0, 5, 10, 44);
export const aiTab = {
  agentSharing: {
    active: true,
    scope: 'all',
    revision: 1,
    sources: [{ id: 'api', label: 'api', sessions: 2, events: 1240, runs: [{}, {}] }],
  },
  agentSetup: { external: true, copilot: true, connected: ['Claude Code'] },
  agentClients: ['Claude Code'],
  agentAsk: {
    sharedAt: handedAt - 4 * 60_000,
    readers: [{ agent: 'Claude Code', at: handedAt }],
    fixes: [
      {
        id: '3',
        message: "TypeError: Cannot read properties of undefined (reading 'id')",
        agent: 'Claude Code',
        phase: 'changed',
        files: 2,
        source: 'api',
        rerun: true,
        at: handedAt,
      },
      {
        id: '2',
        message: 'Timeout calling inventory in GET /orders/*',
        agent: 'GitHub Copilot',
        phase: 'failing',
        files: 1,
        source: 'api',
        occurrences: 3,
        at: handedAt - 9 * 60_000,
        settledAt: handedAt - 2 * 60_000,
      },
      {
        id: '1',
        message: 'Card declined is not handled in POST /checkout',
        agent: 'Claude Code',
        phase: 'fixed',
        files: 1,
        source: 'api',
        events: 214,
        errors: 0,
        at: handedAt - 20 * 60_000,
        settledAt: handedAt - 12 * 60_000,
      },
    ],
  },
};
export const agentSessions = {
  type: 'agentSessions',
  enabled: true,
  sessions: [
    {
      id: 'run-1',
      serverId: 'agents',
      agent: 'Claude Code',
      title: 'Fix checkout TypeError',
      model: 'claude-opus-4-5',
      tokens: { input: 40_000, output: 8_200, cached: 12_000 },
      toolCalls: 31,
      failedCalls: 2,
    },
    {
      id: 'run-2',
      serverId: 'agents',
      agent: 'Codex',
      title: 'Triage payments errors',
      model: 'gpt-5.1-codex',
      tokens: { input: 7_000, output: 1_400, cached: 0 },
      toolCalls: 6,
      failedCalls: 0,
    },
  ],
};

export const aiCallDetail = {
  type: 'aiCall',
  traceId: 't1',
  spanId: 's1',
  detail: {
    call: { ...aiCall, provider: 'openai' },
    messages: [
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
      { traceId: 't1', spanId: 's2' },
    ],
    position: 0,
  },
};

const operation = (name: string, extra: Record<string, unknown> = {}) => ({
  operation: name,
  count: 10,
  errors: 0,
  p50: 20,
  p95: 80,
  totalMs: 300,
  share: 0.2,
  status: { ok: 10, client: 0, server: 0 },
  query: `path:${name.split(' ')[1]}`,
  ...extra,
});
/** The populated Analyze view with a Requests table. */
export const withOperations = {
  ...analysis,
  analysis: {
    ...analysis.analysis,
    operations: [
      operation('GET /orders/*', {
        count: 40,
        errors: 4,
        p95: 900,
        share: 0.6,
        slowest: { id: 7, ms: 900, traceId: 'f1' },
      }),
      operation('POST /pay', { count: 5, p95: 300, share: 0.3 }),
      operation('GET /health', { count: 90, p95: 5, share: 0.1 }),
    ],
  },
};
/** The populated Analyze view with a Requests table, and the field values that set its errors apart. */
export const withContrast = {
  ...withOperations,
  analysis: {
    ...withOperations.analysis,
    contrast: {
      focus: 'errors' as 'errors' | 'window',
      focusCount: 42,
      items: [
        {
          field: 'region',
          label: 'region',
          value: 'eu-west-1',
          focusShare: 0.92,
          restShare: 0.18,
          lift: 5.1,
          query: 'region:"eu-west-1"',
        },
        {
          field: 'operation',
          label: 'operation',
          value: 'POST /api/v2/organizations/checkout/payments/authorize',
          focusShare: 0.6,
          restShare: 0,
          lift: 60,
          query: 'path:/api/v2/organizations/checkout/payments/authorize',
        },
        { field: 'version', label: 'version', value: '2.4.0-rc.1', focusShare: 0.45, restShare: 0.1, lift: 4.5 },
      ],
    },
  },
};

/** A panel with nothing captured yet, capture on, as a fresh local install sees it. */
export const emptySnapshot = {
  ...snapshot,
  newest: 0,
  total: 0,
  retained: 0,
  matched: 0,
  pages: 1,
  events: [],
  servers: [],
  sessions: [],
  captureTerminals: true,
  captureStatus: { state: 'waiting', detail: '', active: 0, failed: 0 },
};

/** The Agents view's message: both agents' use over the month, and sessions of each. */
export function agentsMessage(period = 'month', history: 'today' | 'month' | '30days' = 'month') {
  const now = Date.now();
  const days = Array.from({ length: 30 }, (_, index) => `2026-${index < 10 ? '11' : '12'}-${two(index)}`);
  const use = (costs: number[], tokensPerDollar: number, from = 10) => {
    const spent = days.map((day, index) => ({
      day,
      tokens: costs[index % costs.length] * tokensPerDollar,
      cost: costs[index % costs.length],
    }));
    const total = (first: number) => {
      const covered = spent.slice(first);
      return {
        tokens: covered.reduce((sum, { tokens }) => sum + tokens, 0),
        cost: covered.reduce((sum, { cost }) => sum + cost, 0),
      };
    };
    const { tokens, cost } = spent[29];
    return {
      tokens,
      cost,
      days: spent.filter(({ tokens }) => tokens > 0),
      periods: { today: { tokens, cost }, week: total(23), month: total(from), '30days': total(0) },
    };
  };
  const session = (id: string, agent: string, title: string, input: number, minutes: number) => ({
    id,
    serverId: `src-${id}`,
    agent,
    title,
    model: agent === 'Codex' ? 'gpt-5-codex' : 'claude-opus-5-5',
    tokens: { input, output: 40_000, cached: 0 },
    toolCalls: 3,
    failedCalls: 0,
    lastAt: now - minutes * 60_000,
    cost: { total: input / 1.5e6, input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
  });
  const spans = [
    { period: 'today', from: days[29] },
    { period: 'week', from: days[23] },
    { period: 'month', from: days[10] },
    { period: '30days', from: days[0] },
  ].slice(0, history === '30days' ? 4 : 3);
  return {
    type: 'agents',
    filter: { hiddenAgents: [], activeOnly: false, sort: 'recent', period },
    ai: {
      sessionsEnabled: true,
      sessions: [
        session('a', 'Claude Code', 'Map stack frames through source maps', 18_400_000, 4),
        session('b', 'Claude Code', 'Receive OTLP over gRPC', 9_200_000, 1500),
        session('c', 'Codex', 'Fix the time-zone test on Windows', 4_400_000, 60),
      ],
      sharing: { active: true, sources: 1 },
      agents: ['Claude Code'],
      connected: true,
      usage: {
        ...(history === 'today' ? {} : { calendar: { today: days[29], spans } }),
        claude: { ...use([20, 26, 0, 0, 31, 28, 66, 22, 18, 34.6], 1_506_000), cachedShare: 0.97 },
        codex: {
          ...use([6, 8, 0, 0, 0.1, 12, 22, 6, 0, 8.4], 1_440_000),
          limits: [
            { window: '5h', usedPercent: 38, resetsAt: now + 3 * 3_600_000 },
            { window: 'weekly', usedPercent: 61, resetsAt: now + 4 * 86_400_000 },
          ],
        },
      },
    },
  };
}
/** The day of the month at an index of the 30 days from Nov 21 to Dec 20. */
const two = (index: number) => String(index < 10 ? index + 21 : index - 9).padStart(2, '0');

const SUMMARY_FROM = Date.UTC(2026, 11, 22, 12);
const summarySeries = { from: SUMMARY_FROM, to: SUMMARY_FROM + 1_800_000, bucketMs: 60_000, buckets: 30, outside: 0 };

/** The answer to `level:info | p95(durationMs) by service, method` with `listed` of `total` groups. */
export const groupedSummary = (listed: number, total = listed) => ({
  stage: { fn: 'p95', field: 'durationMs', by: ['service', 'method'], text: 'p95(durationMs) by service, method' },
  matched: total * 10 + 290,
  counted: total * 10,
  lacking: 290,
  missing: [{ field: 'durationMs', events: 290 }],
  groups: Array.from({ length: listed }, (_, index) => ({
    values: [index === 1 ? `a-service-with-a-very-long-name-${'x'.repeat(150)}` : `service-${index}`, 'GET'],
    value: 2706 / (index + 1),
    events: 10,
    // A lone point between gaps, a spike, and a flat line.
    buckets: Array.from({ length: 30 }, (_, at) => (index === 0 && at < 9 && at !== 4 ? null : at === 22 ? 3057 : 600)),
  })),
  totalGroups: total,
  ...(total > listed ? { omitted: { groups: total - listed, events: (total - listed) * 10 } } : {}),
  series: summarySeries,
});

/** The answer to `level:error | count`. */
export const countSummary = {
  stage: { fn: 'count', by: [], text: 'count' },
  matched: 42,
  counted: 42,
  lacking: 0,
  missing: [],
  groups: [
    {
      values: [],
      value: 42,
      events: 42,
      buckets: [1, 2, 1, 0, 2, 1, 1, 3, 0, 1, 1, 2, 0, 1, 1, 1, 2, 0, 1, 1, 1, 5, 6, 3, 2, 1, 0, 1, 1, 0],
    },
  ],
  totalGroups: 1,
  series: summarySeries,
};
