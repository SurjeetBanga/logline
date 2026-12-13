import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Element, viewer } from '../../test/webview-harness';

test('rows show their code link and log doctor finding, with actions, and the Issues tab lists findings', () => {
  const { get, receive, messages, app, flushFrames } = viewer();
  const finding = {
    siteId: 'src/pay.ts\u00004',
    code: 'secret',
    severity: 'warning',
    message: 'Logged a bearer token.',
    file: 'src/pay.ts',
    line: 4,
  };
  assert.equal(get('doctor').hidden, true, 'no Issues tab while log doctor is off');
  assert.equal(get('rowHint').hidden, false, 'first-run tip explains opening events');
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [
      {
        id: 43,
        message: 'charged card',
        level: 'info',
        timestamp: '12:01',
        stream: 'stdout',
        site: true,
        finding: { severity: 'warning', message: finding.message },
      },
    ],
    columns: [],
    page: 0,
    pages: 1,
    matched: 1,
    doctor: { revision: 3, findings: [finding], total: 1 },
  });
  const row = get('logs')
    .querySelectorAll('.event-row')
    .find((item) => String(item.dataset.id) === '43')!;
  const site = row.querySelector('.row-site-button')!;
  const badge = row.querySelector('.row-finding-button')!;
  assert.equal(
    row.querySelector('.message-button')!.title,
    '',
    'no tooltip repeats the message; clicking the row shows it',
  );
  assert.match(badge.title, /Log doctor: Logged a bearer token/);
  const click = (target: Element, selector: string) =>
    get('logs').listeners.get('click')!({
      target: { closest: (wanted: string) => (wanted === selector ? target : undefined) },
    });
  click(site, '.row-icon, .row-action');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'openLogSite', id: 43 });
  const slot = row.querySelector('.row-quick')!;
  assert.equal(slot.children.length, 0, 'quick actions are not built until the row is hovered');
  get('logs').listeners.get('pointerover')!({ target: { closest: () => row } });
  assert.deepEqual(
    slot.children.map((button) => button.className.split(' ').at(-1)),
    ['row-context-button', 'row-break-button'],
  );
  get('logs').listeners.get('pointerover')!({ target: { closest: () => row } });
  assert.equal(slot.children.length, 2, 'hovering again does not add more');
  click(slot.children[1], '.row-icon, .row-action');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'breakOnEvent', id: 43 });
  app.table.invalidateRows();
  app.table.renderWindow();
  const rebuilt = get('logs')
    .querySelectorAll('.event-row')
    .find((item) => String(item.dataset.id) === '43')!;
  assert.notEqual(rebuilt, row);
  assert.equal(
    rebuilt.querySelector('.row-quick')!.children.length,
    2,
    "a re-render under a still pointer keeps the hovered row's actions",
  );
  click(badge, '.row-icon, .row-action');
  assert.deepEqual(
    JSON.parse(JSON.stringify(messages.at(-1))),
    { type: 'details', id: 43 },
    'the badge opens the event in the inspector, where the finding is explained',
  );
  assert.equal(get('rowHint').hidden, true, 'opening an event dismisses the tip');
  assert.equal(get('inspector').hidden, false);
  receive({
    type: 'details',
    id: 43,
    text: 'raw',
    target: 'main',
    exceptions: [],
    site: 'src/pay.ts:4',
    findings: [finding],
  });
  assert.match(
    get('inspectorBody').querySelector('.event-finding')!.className,
    /severity-warning/,
    'the open event explains the finding',
  );

  assert.equal(get('doctor').hidden, true, 'the Issues tab shows only while its view is open');
  assert.equal(get('issuesChip').hidden, false);
  assert.equal(get('doctorCount').textContent, '1 issue');
  assert.match(get('issuesChip').className, /has-warnings/);
  const item = get('doctorList').querySelectorAll('.doctor-item')[0];
  assert.equal(item.querySelector('.doctor-location')!.textContent, 'pay.ts:4');
  const fix = item.querySelectorAll('.doctor-action').find((button) => button.textContent === 'Fix…')!;
  // As in the page, the list sits inside the Issues view.
  get('doctorView').append(get('doctorList'));
  get('issuesChip').listeners.get('click')!();
  assert.equal(app.views.active(), 'doctor');
  assert.equal(get('doctor').hidden, false);
  assert.equal(get('doctorView').hidden, false);
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? fix : undefined) },
  });
  assert.equal(app.views.active(), 'doctor', 'a fix opens the editor and leaves the tab in place');
  const showEvents = item.querySelectorAll('.doctor-action').find((button) => button.textContent === 'Show events')!;
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? showEvents : undefined) },
  });
  assert.equal(messages.at(-1)!.action, 'showEvents');
  assert.equal(app.views.active(), 'logs', 'the events it filters to come into view');
  // A thumbs up or down says whether this kind of finding helps, then thanks instead of asking again.
  const vote = item.querySelectorAll('.doctor-vote').find((button) => button.dataset.doctorFeedback === 'false')!;
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-feedback]' ? vote : undefined) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'doctorFeedback',
    code: 'secret',
    helpful: false,
  });
  assert.equal(item.querySelectorAll('.doctor-vote').length, 0);
  assert.equal(item.querySelector('.doctor-thanks')!.textContent, 'Thanks');
  app.bridge.pending = false;
  app.bridge.request(true);
  assert.equal(messages.at(-1)!.doctorRevision, 3, 'the host can skip a list the view already has');
  // The guide can point into the Issues view though its tab is hidden until then.
  Object.assign(get('doctorView'), { id: 'doctorView' }).classList.add('view-panel');
  assert.equal(get('doctor').hidden, true);
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 102,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 102,
    retained: 102,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    doctor: { revision: 3, total: 1 },
    reveal: { target: 'doctorView' },
  });
  flushFrames();
  assert.equal(app.views.active(), 'doctor');
  assert.ok(get('doctorView').classList.contains('reveal-pulse'));
  assert.equal(
    get('doctorList').querySelectorAll('.doctor-item').length,
    1,
    'a snapshot without the list keeps the one shown',
  );
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 103,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 103,
    retained: 103,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    doctor: { revision: 4, total: 0, findings: [] },
  });
  assert.equal(get('issuesChip').hidden, true, 'with nothing found the chip is hidden');
  assert.match(get('issuesChip').className, /is-clear/);
  assert.equal(get('doctorCount').hidden, true);
  assert.match(get('doctorList').querySelector('.popover-empty')!.textContent, /No problems found so far/);
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? fix : undefined) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), {
    type: 'doctorAction',
    action: 'fix',
    siteId: finding.siteId,
  });
});

test('a leak in output no statement accounts for names its source and opens an example locally', () => {
  const { get, receive, messages } = viewer();
  const finding = {
    code: 'secret',
    severity: 'warning',
    message: 'Vendor SDK logged a JSON Web Token.',
    source: 'Vendor SDK',
    eventId: 77,
  };
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 101,
    status: 'Running',
    command: 'node server',
    running: true,
    total: 101,
    retained: 101,
    discarded: 0,
    bytes: 1000,
    maxBytes: 10000,
    truncated: 0,
    events: [],
    columns: [],
    page: 0,
    pages: 1,
    matched: 0,
    doctor: { revision: 1, findings: [finding], total: 1 },
  });
  const item = get('doctorList').querySelectorAll('.doctor-item')[0];
  assert.equal(item.querySelector('.doctor-source')!.textContent, 'Vendor SDK');
  assert.equal(
    item.querySelectorAll('.doctor-action').length - item.querySelectorAll('.doctor-vote').length,
    1,
    'nothing to open or fix in the editor',
  );
  assert.equal(item.querySelectorAll('.doctor-vote').length, 2, 'it can still be voted on');
  const example = item.querySelector('.doctor-action')!;
  assert.equal(example.dataset.doctorAction, 'example');
  const sent = messages.length;
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? example : undefined) },
  });
  assert.equal(get('contextDialog').open, true);
  assert.deepEqual(
    messages.slice(sent).map((message) => [message.type, message.id]),
    [['context', 77]],
  );
});

test('an OpenTelemetry convention finding names its service and opens a trace that shows it', () => {
  const { get, app, dom, receive, messages } = viewer();
  const finding = {
    code: 'span-name-ids',
    severity: 'warning',
    message: 'Names 4 spans with ids in them.',
    source: 'api',
    traceId: 'abc123',
  };
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 1,
    status: 'Running',
    command: '',
    running: true,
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
    doctor: { revision: 1, findings: [finding], total: 1 },
  });
  assert.match(
    get('doctorList').querySelectorAll('.doctor-group')[0].children[0].textContent,
    /OpenTelemetry conventions · 1/,
  );
  const item = get('doctorList').querySelectorAll('.doctor-item')[0];
  assert.equal(item.querySelector('.doctor-source')!.textContent, 'api');
  const trace = item.querySelector('.doctor-action')!;
  assert.equal(trace.textContent, 'Show trace');
  get('doctorView').listeners.get('click')!({
    target: { closest: (wanted: string) => (wanted === '[data-doctor-action]' ? trace : undefined) },
  });
  assert.equal(app.views.active(), 'traces', 'the trace opens in the Requests tab');
  assert.equal(dom.body.dataset.inspector, 'trace');
  assert.equal(get('inspectorTitle').textContent, 'Trace abc123');
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'trace', traceId: 'abc123' });
});
