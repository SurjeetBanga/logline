import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reflectAria } from '../../test/aria-reflection';

// buildEventFields only creates elements and sets their text, attributes, and classes, so a small
// document is enough to check what it builds.
class Node {
  children: Node[] = [];
  className = '';
  textContent = '';
  title = '';
  type = '';
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  append(...children: Node[]) {
    this.children.push(...children);
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  cloneNode() {
    return new Node();
  }
  all(className: string): Node[] {
    return this.children.flatMap((child) => [
      ...(child.className.split(' ').includes(className) ? [child] : []),
      ...child.all(className),
    ]);
  }
}
reflectAria(Node);
(globalThis as { document?: unknown }).document = {
  createElement: () => new Node(),
  createElementNS: () => new Node(),
};

import { agentCallActions, buildEventFields, requestDetailActions } from './details';
import { Element, clickOn, rowButton, viewer } from '../../test/webview-harness';

const fields = (text: string | undefined) => buildEventFields(text) as unknown as Node | undefined;

test('a JSON object becomes a list of fields, each scalar with Show only, Exclude, and Chart over time', () => {
  const list = fields('{"user":"ana","count":3,"ok":false}')!;
  assert.equal(list.className, 'event-fields');
  assert.equal(list.attributes.role, 'list');
  const rows = list.all('event-field');
  assert.deepEqual(
    rows.map((row) => [row.all('event-field-name')[0].textContent, row.all('event-field-value')[0].textContent]),
    [
      ['user', 'ana'],
      ['count', '3'],
      ['ok', 'false'],
    ],
  );
  const [include, exclude] = rows[0].all('field-filter');
  assert.equal(include.textContent, '+');
  assert.equal(include.dataset.field, 'user');
  assert.equal(include.dataset.value, 'ana');
  assert.equal(include.dataset.exclude, undefined);
  assert.equal(include.attributes['aria-label'], 'Show only user: ana');
  assert.equal(exclude.dataset.exclude, 'true');
  assert.equal(exclude.attributes['aria-label'], 'Exclude user: ana');
  const chart = rows[0].all('field-filter')[2];
  assert.equal(chart.dataset.chart, 'true');
  assert.equal(chart.dataset.field, 'user');
  assert.equal(chart.attributes['aria-label'], 'Chart user: ana over time');
  assert.equal(rows[1].all('field-filter')[0].dataset.value, '3');
  assert.equal(rows[2].all('field-filter')[0].dataset.value, 'false');
});

test('a nested, null, or empty value is listed without filter buttons', () => {
  const list = fields('{"nested":{"a":1},"list":[1,2],"none":null,"empty":""}')!;
  const rows = list.all('event-field');
  assert.equal(rows.length, 4);
  for (const row of rows) assert.equal(row.all('field-filter').length, 0, row.all('event-field-name')[0].textContent);
  assert.equal(rows[0].all('event-field-value')[0].textContent, '{"a":1}');
  assert.equal(rows[1].all('event-field-value')[0].textContent, '[1,2]');
  assert.equal(rows[2].all('event-field-value')[0].textContent, 'null');
});

test('text that is not a JSON object has no field list', () => {
  for (const text of [undefined, '', 'plain text', '{not json', '[1,2]', '"string"', '42', '{}', 'null'])
    assert.equal(fields(text), undefined, String(text));
});

test('an agent tool call offers its logs, transcript, and command, and a prompt only its transcript', () => {
  const calls = (fields: Record<string, string | number | boolean> | undefined) =>
    (agentCallActions(7, { fields }) as unknown as Node[]).map((button) => [
      button.className,
      button.dataset.call,
      button.dataset.id,
    ]);
  assert.deepEqual(calls({ kind: 'agent', action: 'tool', command: 'npm test' }), [
    ['event-action agent-call-button', 'logs', '7'],
    ['event-action agent-call-button', 'transcript', '7'],
    ['event-action agent-call-button', 'terminal', '7'],
  ]);
  assert.deepEqual(
    calls({ kind: 'agent', action: 'prompt' }).map((button) => button[1]),
    ['transcript'],
  );
  assert.deepEqual(calls({ kind: 'http' }), []);
  assert.deepEqual(calls(undefined), []);
});

test('the details reply rebuilds the inspector body for the selected event and ignores other ids', () => {
  const { get, receive } = viewer();
  const raw = () => get('inspectorBody').children[0].children.at(-1)?.textContent;
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(raw(), 'Loading…');
  receive({ type: 'details', id: 7, text: 'someone else', exceptions: [] });
  assert.equal(raw(), 'Loading…', 'another id is ignored');
  receive({ type: 'details', id: 42, text: 'the full text', exceptions: [] });
  assert.equal(raw(), 'the full text');
  assert.equal(get('inspectorBody').querySelector('.detail-hint')?.classList.contains('detail-hint'), true);
  get('inspectorClose').listeners.get('click')!();
  receive({ type: 'details', id: 42, text: 'late', exceptions: [] });
  assert.equal(get('inspectorBody').children.length, 0, 'a reply after closing does not reopen or fill it');
  assert.equal(get('inspector').hidden, true);
});

test('a JSON event lists its fields, and each field adds or excludes its value in the search', () => {
  const { get, receive, messages } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  assert.equal(get('inspectorBody').querySelector('.event-fields'), undefined, 'no list while the text loads');
  receive({
    type: 'details',
    id: 42,
    text: JSON.stringify({ user: 'ana', count: 3, nested: { a: 1 }, empty: '' }),
    exceptions: [],
  });
  const rows = get('inspectorBody').querySelectorAll('.event-field');
  assert.deepEqual(
    rows.map((row) => row.querySelector('.event-field-name')!.textContent),
    ['user', 'count', 'nested', 'empty'],
  );
  const buttons = get('inspectorBody').querySelectorAll('.field-filter');
  assert.equal(buttons.length, 6, 'a nested or empty value has no filter buttons');
  const [include, exclude, chart] = buttons;
  const click = (button: Element) => get('inspectorBody').listeners.get('click')!(clickOn('.field-filter', button));
  click(include);
  assert.equal(get('search').value, 'timeout user:"ana"');
  assert.equal(messages.at(-1)?.type, 'snapshot');
  assert.equal(messages.at(-1)?.query, 'timeout user:"ana"');
  click(exclude);
  assert.equal(get('search').value, 'timeout user:"ana" -user:"ana"');
  // A field name the search cannot express explains itself instead.
  const odd = buttons[0].cloneNode();
  odd.dataset.field = 'bad-key';
  odd.dataset.value = 'x';
  click(odd);
  assert.equal(get('search').value, 'timeout user:"ana" -user:"ana"');
  assert.match(odd.title, /cannot be used/);
  // Chart over time opens Analyze with the value's term as a series, and leaves the search as it was.
  click(chart);
  assert.equal(get('analysisView').hidden, false);
  const asked = messages.filter((message) => message.type === 'analysis').at(-1);
  assert.deepEqual(
    (asked?.series as { query: string; measure: string }[] | undefined)?.map(({ query, measure }) => ({
      query,
      measure,
    })),
    [{ query: 'user:"ana"', measure: 'count' }],
  );
  assert.equal(get('search').value, 'timeout user:"ana" -user:"ana"');
});

test('an open event explains log doctor findings on its statement', () => {
  const { renderDetails } = viewer();
  const details = renderDetails(42, 'raw', [], {
    site: 'src/pay.ts:4',
    findings: [
      {
        siteId: 's',
        code: 'secret',
        severity: 'warning',
        message: 'Logged a bearer token.',
        file: 'src/pay.ts',
        line: 4,
      },
    ],
  });
  const banner = details.querySelector('.event-finding')!;
  assert.match(banner.className, /severity-warning/);
  assert.deepEqual(
    banner
      .querySelectorAll('.doctor-action')
      .map((button) => [button.textContent, button.dataset.doctorAction, button.dataset.siteId]),
    [
      ['Fix…', 'fix', 's'],
      ['Show events', 'showEvents', 's'],
    ],
  );
  assert.equal(renderDetails(42, 'raw', []).querySelector('.event-finding'), undefined);
});

test('the inspector links the event to its log statement and the trace', () => {
  const { get, app, dom, renderDetails, messages, receive } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  receive({ type: 'details', id: 42, text: 'raw', exceptions: [], site: 'src/auth.ts:18', traceId: 'abc123' });
  const details = get('inspectorBody').querySelector('.event-details')!;
  const site = details.querySelector('.log-site-button')!;
  const trace = details.querySelector('.trace-button')!;
  assert.equal(site.querySelector('.event-action-label')!.textContent, 'Open code · auth.ts:18');
  assert.match(site.title, /src\/auth\.ts:18/);
  assert.equal(trace.dataset.traceId, 'abc123');
  const click = (target: Element, selector: string) =>
    get('inspectorBody').listeners.get('click')!(clickOn(selector, target));
  click(site, '.log-site-button');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'openLogSite', id: 42 });
  click(trace, '.trace-button');
  assert.equal(app.views.active(), 'traces', 'the trace opens in the Requests tab');
  assert.equal(dom.body.dataset.inspector, 'trace', 'the trace replaces the event in the inspector');
  assert.equal(app.state.selected, undefined, 'the event is no longer selected');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 'abc123' });
  // Actions that do not apply stay visible, explain why, and do nothing when clicked.
  const plain = renderDetails(43, 'raw', []);
  const unavailable = plain.querySelector('.trace-button')!;
  assert.match(String(unavailable.dataset.unavailable), /No trace id/);
  assert.equal(unavailable.attributes['aria-disabled'], 'true');
  assert.match(String(plain.querySelector('.log-site-button')!.dataset.unavailable), /No code location/);
  const sent = messages.length;
  get('inspectorBody').listeners.get('click')!(clickOn('.event-action', plain.querySelector('.log-site-button')));
  assert.equal(messages.length, sent);
  assert.equal(dom.body.dataset.inspector, 'trace', 'unchanged');
  assert.match(
    String(renderDetails(44, undefined, []).querySelector('.trace-button')!.dataset.unavailable),
    /Checking/,
    'unknown while details load',
  );
});

test('a JSON error shows the crash that followed it, and the crash links back', () => {
  const { renderDetails } = viewer();
  const exceptions = [
    {
      title: 'Exception',
      lines: [
        { text: 'TypeError: x' },
        { text: '    at f (/srv/a.js:3:7)', source: { file: '/srv/a.js', line: 3, column: 7 } },
      ],
    },
  ];
  const error = renderDetails(42, '{"level":"error"}', [], { crash: { id: 43, message: 'TypeError: x', exceptions } });
  const note = error.querySelector('.event-attachment')!;
  assert.equal(note.children[1].children[0].textContent, 'A crash followed this error: ');
  assert.equal(note.querySelector('.context-button')!.dataset.id, '43');
  // Frames open from the crash event, which owns them.
  const frame = error.querySelector('.source-link')!;
  assert.deepEqual([frame.dataset.id, frame.dataset.block, frame.dataset.line], ['43', '0', '1']);
  const crash = renderDetails(43, 'TypeError: x', exceptions, { attachedTo: { id: 42, message: 'checkout failed' } });
  const back = crash.querySelector('.event-attachment')!;
  assert.equal(back.children[1].children[0].textContent, 'This crash followed a JSON error: ');
  assert.equal(back.querySelector('.context-button')!.dataset.id, '42');
});

test('an open JSON error shows its crash in the inspector, and the crash row links back', () => {
  const { get, receive, messages } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 2,
    status: 'Running',
    command: 'npm run dev',
    running: true,
    total: 2,
    retained: 2,
    discarded: 0,
    bytes: 100,
    maxBytes: 10000,
    truncated: 0,
    events: [
      { id: 1, message: 'checkout failed', level: 'error', timestamp: '12:01', stream: 'terminal' },
      { id: 2, message: 'TypeError: x', level: 'error', timestamp: '12:01', stream: 'terminal', attachedTo: 1 },
    ],
    columns: [],
    page: 0,
    pages: 1,
    matched: 2,
  });
  const rows = get('logs').querySelectorAll('.event-row');
  const crashRow = rows.find((item) => String(item.dataset.id) === '2')!;
  const back = crashRow.querySelector('.row-attached-button')!;
  assert.equal(back.dataset.id, '1');
  get('logs').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '.row-icon, .row-action' ? back : undefined) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'context', id: 1 });
  const errorRow = rows.find((item) => String(item.dataset.id) === '1')!;
  get('logs').listeners.get('click')!({
    target: {
      closest: (wanted: string) =>
        wanted === '.message-button' ? errorRow.querySelector('.message-button') : undefined,
    },
  });
  const exceptions = [
    {
      title: 'Exception',
      lines: [
        { text: 'TypeError: x' },
        { text: '    at f (/srv/a.js:3:7)', source: { file: '/srv/a.js', line: 3, column: 7 } },
      ],
    },
  ];
  receive({
    type: 'details',
    id: 1,
    text: '{"level":"error"}',
    target: 'main',
    exceptions: [],
    crash: { id: 2, message: 'TypeError: x', exceptions },
  });
  assert.equal(
    get('inspectorBody').querySelector('.event-attachment')?.querySelector('.context-button')?.dataset.id,
    '2',
  );
  assert.equal(get('inspectorBody').querySelector('.source-link')?.dataset.id, '2');
});

test('the inspector hands the open error to an agent with Investigate', () => {
  const { get, messages, receive } = viewer();
  get('logs').listeners.get('click')!(clickOn('.message-button', rowButton(get, 42)));
  receive({ type: 'details', id: 42, text: 'raw', exceptions: [] });
  const notError = get('inspectorBody').querySelector('.event-details')!.querySelector('.investigate-button')!;
  assert.equal(
    notError.getAttribute('aria-disabled'),
    'true',
    'an event that is not an error has nothing to watch for',
  );
  assert.match(notError.title, /not an error/);
  receive({ type: 'details', id: 42, text: 'raw', exceptions: [], error: true });
  const button = get('inspectorBody').querySelector('.event-details')!.querySelector('.investigate-button')!;
  assert.equal(button.querySelector('.event-action-label')?.textContent, 'Fix');
  assert.equal(button.getAttribute('aria-disabled'), null);
  get('inspectorBody').listeners.get('click')!(clickOn('.investigate-button', button));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'investigate', id: 42, from: 'inspector' });
});

test('a frame a source map placed says where it opens', () => {
  const { renderDetails } = viewer();
  const details = renderDetails(7, 'TypeError: x', [
    {
      title: 'Exception',
      lines: [
        {
          text: '    at total (/app/out/cart.js:41:13)',
          source: { file: '/app/src/cart.ts', line: 52, column: 7 },
          compiled: { file: '/app/out/cart.js', line: 41, column: 13 },
        },
        { text: '    at main (/app/src/main.ts:3:1)', source: { file: '/app/src/main.ts', line: 3, column: 1 } },
      ],
    },
  ]);
  const [mapped, plain] = details.querySelectorAll('.source-link');
  assert.equal(mapped.title, 'Open /app/src/cart.ts:52');
  assert.equal(mapped.querySelector('.source-mapped')!.textContent, ' → cart.ts:52');
  assert.equal(plain.title, 'Open /app/src/main.ts:3');
  assert.equal(plain.querySelector('.source-mapped'), undefined);
});

test('a browser request without its details offers to record them for its origin', () => {
  const entries = (fields: object) => Object.entries(fields);
  const request = { kind: 'request', url: 'http://localhost:4000/api/orders?page=2' };
  const [button] = requestDetailActions(7, 'browser', entries(request)) as unknown as Node[];
  assert.equal(button.className, 'event-action request-details-button');
  assert.equal(button.dataset.id, '7');
  assert.match(String(button.title), /requests to http:\/\/localhost:4000,/);
  for (const [stream, fields] of [
    ['import', request],
    ['browser', { ...request, requestHeaders: { accept: '*/*' } }],
    ['browser', { kind: 'console', url: request.url }],
    ['browser', { kind: 'request', url: 'ws://localhost:4000/socket' }],
    ['browser', { kind: 'request', url: 'not a url' }],
    ['browser', { kind: 'request' }],
  ] as const)
    assert.deepEqual(requestDetailActions(7, stream, entries(fields)), [], JSON.stringify(fields));
  assert.deepEqual(requestDetailActions(7, 'browser', undefined), []);
});
