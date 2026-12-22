import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServiceMap, ServiceMapNode } from '../../core/otel/service-map';
import { answering, checkoutMap, FAILED, longMap, lonelyMap, loopMap } from '../../test/ui/trace-data';
import { clock, Element, railSnapshot, sent, viewer } from '../../test/webview-harness';
import { drawnPart, kindOf } from './service-map';

const everything = { query: '', levels: undefined, server: '' };

/** The panel with its service map open; `answer` replies to what it has asked since. */
function openMap(saved: Record<string, unknown> = {}, map: { map: ServiceMap } = checkoutMap) {
  const panel = viewer({ ...everything, ...saved });
  const { get, messages, receive } = panel;
  const last = (type: string) =>
    sent(messages)
      .filter((message) => message.type === type)
      .at(-1);
  const answerMap = (next = map) =>
    receive(JSON.parse(JSON.stringify({ ...next, type: 'serviceMap', requestId: last('serviceMap')!.requestId })));
  get('traces').listeners.get('click')!();
  if (!saved.requestsMap) get('requestsMap').listeners.get('click')!();
  const map$ = get('serviceMap');
  const all = (selector: string) => map$.querySelectorAll(selector);
  const canvas = all('.map-canvas')[0];
  const details = all('.map-details')[0];
  const node = (id: string) => all('.map-node').find((card) => card.dataset.node === id)!;
  return {
    ...panel,
    last,
    answerMap,
    all,
    canvas,
    details,
    node,
    line: (start: string) => all('.map-edge').find((edge) => edge.dataset.edge === start.replaceAll('|', '\0'))!,
    click: (target: Element) => canvas.listeners.get('click')!({ target }),
    key: (target: Element, key: string) => {
      let prevented = false;
      canvas.listeners.get('keydown')!({ key, target, preventDefault: () => (prevented = true) });
      return prevented;
    },
    button: (label: string) =>
      details.children
        .flatMap((child) => [child, ...child.children, ...child.children.flatMap((c) => c.children)])
        .find((child) => child.textContent === label)!,
  };
}
const press = (button: Element) => button.listeners.get('click')!({ target: button });
const texts = (element: Element): string =>
  [element.textContent, ...element.children.map(texts)].filter(Boolean).join(' ');

test('the Service map button puts the map in place of the list, and the panel comes back to it', () => {
  const { get, last, answerMap, all, node, savedStates, messages } = openMap();
  assert.equal(get('requestsMap').getAttribute('aria-pressed'), 'true');
  assert.equal(get('requestsList').getAttribute('aria-pressed'), 'false');
  assert.equal(get('requestRecent').hidden, true);
  assert.equal(get('tracesStatus').textContent, 'Loading…');
  const { requestId, ...asked } = last('serviceMap')!;
  assert.deepEqual(asked, { type: 'serviceMap' });
  assert.ok(requestId);
  assert.equal(sent(messages).filter(({ type }) => type === 'serviceMap').length, 1);
  assert.equal(savedStates.at(-1)!.requestsMap, true);
  assert.equal(sent(messages).filter(({ action }) => action === 'service_map').length, 1);

  answerMap();
  assert.equal(get('tracesStatus').textContent, '7 requests, 91 spans');
  assert.deepEqual(
    all('.map-node').map((card) => card.getAttribute('aria-label')),
    [
      'orders 1 failed 7 calls, p95 460 ms, Service',
      'web 1 failed 7 requests, p95 467 ms, Service',
      'mailer 6 messages, p95 30 ms, Service',
      'shop 37 calls, p95 16 ms, PostgreSQL',
      'cache 7 calls, p95 2 ms, Redis',
      'api.stripe.com 1 failed 7 calls, p95 420 ms, Outside host',
      'orders 6 messages, p95 2 ms, Kafka queue',
    ],
  );
  assert.deepEqual(
    all('.map-kind').map((label) => label.textContent),
    ['PostgreSQL', 'Redis', 'Outside host', 'Kafka queue'],
  );
  assert.equal(node('service:web').tabIndex, 0, 'the first caller is the tab stop');
  // The same calls as a table, for screen readers.
  const table = all('.map-text')[0].children[0];
  assert.equal(table.getAttribute('aria-label'), 'Calls on the service map');
  const rows = table.children[1].children.map((row) => row.children.map((cell) => cell.textContent));
  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.find((row) => row[1] === 'api.stripe.com'),
    ['orders', 'api.stripe.com', 'Outside host', '7 calls', '1', '64 ms', '420 ms'],
  );

  // Reopened, the panel shows the map, and does not count it as chosen again.
  const again = openMap({ requestsMap: true });
  assert.ok(again.last('serviceMap'));
  assert.equal(again.last('traces'), undefined, 'the list is not asked for while the map is shown');
  assert.equal(sent(again.messages).filter(({ action }) => action === 'service_map').length, 0);
  again.get('requestsList').listeners.get('click')!();
  assert.ok(again.last('traces'));
  assert.equal(again.savedStates.at(-1)!.requestsMap, undefined);
  assert.equal(again.get('serviceMap').hidden, true);
  // Choosing the view that is shown does nothing.
  const count = again.messages.length;
  again.get('requestsList').listeners.get('click')!();
  assert.equal(again.messages.length, count);
});

test('a chosen line shows its figures, and leads to its requests, its example, and its logs', () => {
  const { get, answerMap, canvas, details, line, click, button, last, messages, app, node, receive } = openMap();
  answerMap();
  const edge = line('call|service:orders|external:api.stripe.com');
  click(edge);
  assert.equal(details.hidden, false);
  assert.ok(edge.classList.contains('picked'));
  assert.ok(node('service:orders').classList.contains('linked'));
  assert.match(texts(details), /orders to api\.stripe\.com .*Calls 7 Failed 1 \(14%\) p50 64 ms p95 420 ms/);

  press(button('Open the failed one'));
  assert.equal(last('trace')!.traceId, FAILED);
  assert.equal(last('span')!.traceId, FAILED);
  assert.equal(get('serviceMap').hidden, false, 'the trace opens beside the map');

  press(button('Show these requests'));
  assert.deepEqual(last('traces'), {
    type: 'traces',
    through: { from: 'service:orders', to: 'external:api.stripe.com' },
  });
  answering(
    () => [last('traces') as { type: string }],
    (message) => receive(message),
  )();
  assert.equal(get('requestsTitle').textContent, 'Requests through orders to api.stripe.com');
  assert.equal(get('requestsAll').textContent, 'All requests');
  assert.equal(get('requestsAll').hidden, false);
  get('requestsAll').listeners.get('click')!();
  assert.deepEqual(last('traces'), { type: 'traces' });

  // Back on the map, the line is still chosen, and its logs are a search away.
  get('requestsMap').listeners.get('click')!();
  assert.equal(details.hidden, false);
  press(button('Show logs of orders'));
  assert.equal(app.views.active(), 'logs');
  assert.equal(app.search.query(), 'service:"orders"');
  assert.ok(canvas && messages.length);
});

test('a chosen card lists its calls, and Escape gives focus back to it', () => {
  const { get, answerMap, details, node, click, key, dom, button, all } = openMap();
  answerMap();
  click(node('service:orders'));
  assert.equal(node('service:orders').getAttribute('aria-pressed'), 'true');
  assert.match(texts(details), /Called by web 7 calls.*1 failed Calls shop 37 calls/);
  assert.equal(all('.map-edge').filter((line) => line.classList.contains('linked')).length, 5);
  // A call in the list opens as the line would.
  const stripe = button('api.stripe.com');
  press(stripe);
  assert.match(texts(details), /^\s*orders to api\.stripe\.com/);

  let stopped = 0;
  const escape = () => get('serviceMap').listeners.get('keydown')!({ key: 'Escape', stopPropagation: () => stopped++ });
  escape();
  assert.equal(details.hidden, true);
  assert.equal(dom.activeElement, node('service:orders'));
  escape();
  assert.equal(stopped, 1, 'with nothing chosen, Escape is left to the panel');

  assert.equal(key(node('service:orders'), 'ArrowRight'), true);
  assert.notEqual(dom.activeElement, node('service:orders'));
  assert.equal(key(node('service:web'), 'ArrowLeft'), false);
  // Choosing the same card again closes it, and so does the close button.
  click(node('service:web'));
  click(node('service:web'));
  assert.equal(details.hidden, true);
  click(node('queue:kafka|orders'));
  assert.match(texts(details), /Kafka queue Messages 6 Failed 0/);
  press(details.querySelectorAll('.map-close')[0]);
  assert.equal(details.hidden, true);
  click(all('.map-canvas')[0]);
  assert.equal(details.hidden, true);
});

test('the rail leaves services out, and keeps only failed or slow calls', () => {
  const { get, answerMap, all } = openMap();
  answerMap();
  const names = () => all('.map-name').map((name) => name.textContent);
  const toggle = (label: string) => {
    const row = get('tabRailList')
      .querySelectorAll('.rail-row')
      .find((item) => texts(item).includes(label))!;
    const box = [row, ...row.children, ...row.children.flatMap((child) => child.children)].find((part) =>
      part.listeners.get('click'),
    )!;
    box.listeners.get('click')!({ target: box, preventDefault() {}, stopPropagation() {} });
  };
  toggle('mailer');
  assert.ok(!names().includes('mailer'));
  toggle('orders');
  assert.deepEqual(names(), ['web'], 'what only a hidden service called goes with it');
  toggle('orders');
  toggle('Only failed calls');
  assert.deepEqual(names(), ['orders', 'web', 'api.stripe.com']);
  toggle('Calls slower than 1 s');
  assert.deepEqual(names(), []);
  assert.match(texts(all('.map-text')[0]), /No calls match the rail’s filters\./);
});

test('the map follows the panel’s search, source, and levels, and says so', () => {
  const { get, last, answerMap, app } = openMap({ query: 'level:error', server: 'api', levels: ['error'] });
  const { requestId, ...asked } = last('serviceMap')!;
  assert.ok(requestId);
  assert.deepEqual(asked, {
    type: 'serviceMap',
    query: 'level:error',
    serverId: 'api',
    levels: ['error'],
  });
  answerMap();
  assert.equal(get('tracesStatus').textContent, '7 requests, 91 spans that match the Logs tab’s filter');
  app.search.setQuery('charge', true);
  assert.equal(last('serviceMap')!.query, 'charge');
  const empty = { map: { ...checkoutMap.map, nodes: [], edges: [], traces: 0, spans: 0 } };
  answerMap(empty);
  assert.equal(get('requestsEmpty').hidden, false);
  assert.match(texts(get('requestsEmpty')), /No matching requests with spans/);
});

test('with no spans yet the map shows the tab’s card, with the receiver’s button', () => {
  const empty = { map: { ...checkoutMap.map, nodes: [], edges: [], traces: 0, spans: 0 } };
  const { get, answerMap, receive, messages } = openMap({}, empty);
  answerMap();
  assert.equal(get('tracesStatus').textContent, 'No spans yet');
  assert.match(texts(get('requestsEmpty')), /No spans yet .*Receive OpenTelemetry/);
  get('requestsEmpty').listeners.get('click')!({ target: { closest: () => ({}) } });
  assert.deepEqual(sent(messages).at(-1), { type: 'toggleOtlp', enabled: true });
  receive({ ...railSnapshot, status: 'Running', otlp: { running: true, endpoint: 'http://127.0.0.1:4999' } });
  assert.match(texts(get('requestsEmpty')), /The receiver listens on http:\/\/127\.0\.0\.1:4999/);
  answerMap(checkoutMap);
  assert.equal(get('requestsEmpty').hidden, true);
});

test('late answers, answers for a view that is gone, and failures', () => {
  const { get, last, answerMap, receive, app, all } = openMap();
  receive({ type: 'serviceMap', requestId: 99, map: checkoutMap.map });
  assert.equal(all('.map-node').length, 0, 'an answer to another request is dropped');
  receive({ type: 'viewError', view: 'serviceMap', requestId: 99, message: 'old' });
  assert.equal(get('tracesStatus').textContent, 'Loading…');
  receive({ type: 'viewError', view: 'serviceMap', requestId: last('serviceMap')!.requestId, message: 'boom' });
  assert.equal(get('tracesStatus').textContent, 'Could not load the service map: boom');
  app.search.setQuery('later', true);
  assert.equal(get('tracesStatus').textContent, 'Could not load the service map: boom', 'until the next answer');
  app.views.show('logs');
  answerMap();
  assert.equal(all('.map-node').length, 0);
});

test('an open map follows new spans at most once per interval, and not while it is hidden', () => {
  const panel = openMap();
  const { answerMap, app, runtime, timers, messages, get, all } = panel;
  const time = clock(runtime, timers);
  answerMap();
  const asked = () => sent(messages).filter(({ type }) => type === 'serviceMap').length;
  const first = all('.map-node')[0];
  assert.equal(
    time.fireNew(() => {
      app.traceList.update('basis:2');
      app.traceList.update('basis:3');
    }),
    1,
  );
  assert.equal(asked(), 2);
  answerMap();
  assert.equal(all('.map-node')[0], first, 'an unchanged map is left alone');
  time.fireNew(() => app.traceList.update('basis:4'));
  assert.equal(asked(), 3);
  // Asked again before the answer came, it waits.
  time.fireNew(() => app.traceList.update('basis:5'));
  assert.equal(asked(), 3);
  get('requestsList').listeners.get('click')!();
  assert.equal(
    time.fireNew(() => app.traceList.update('basis:6')),
    1,
    'only the list follows them now',
  );
  assert.equal(asked(), 3);
});

test('a redrawn map keeps the chosen card and focus while they are still on it', () => {
  const { answerMap, node, click, details, app, dom } = openMap();
  answerMap();
  click(node('service:orders'));
  app.search.setQuery('one', true);
  answerMap(loopMap);
  assert.equal(details.hidden, false, 'the loop has an orders service too');
  assert.equal(dom.activeElement, node('service:orders'));
  app.search.setQuery('two', true);
  answerMap(lonelyMap);
  assert.equal(details.hidden, true);
  assert.equal(dom.activeElement, node('service:worker'));
});

test('what is not on the map is said under it', () => {
  const note = (map: { map: ServiceMap }) => {
    const panel = openMap({}, map);
    panel.answerMap();
    const { textContent, hidden } = panel.all('.flame-notes')[0];
    return hidden ? undefined : textContent;
  };
  assert.equal(note(checkoutMap), undefined);
  assert.equal(
    note(lonelyMap),
    '1 span came without the span that made the call, so who called is not shown. 1 call did not say what it called.',
  );
  const cut = { map: { ...longMap.map, unnamed: 3, omitted: { spans: 1200, nodes: 1, edges: 31 } } };
  assert.equal(
    note(cut),
    '3 calls did not say what they called. Left out, because there is too much to draw: 1 service or host, 31 lines, 1,200 older spans. A search in the Logs tab narrows the map.',
  );
});

test('a node is named by what it is, and a filter keeps what its calls join', () => {
  const node = (kind: ServiceMapNode['kind'], system?: string) =>
    kindOf({ id: 'x', kind, name: 'x', ...(system ? { system } : {}), layer: 0, count: 0, errors: 0 });
  assert.deepEqual(
    [
      node('service'),
      node('external'),
      node('database'),
      node('database', 'PostgreSQL'),
      node('database', 'surrealdb'),
    ],
    ['Service', 'Outside host', 'Database', 'PostgreSQL', 'surrealdb'],
  );
  assert.deepEqual([node('queue'), node('queue', 'rabbitmq')], ['Queue', 'RabbitMQ queue']);
  const { nodes, edges } = drawnPart(checkoutMap.map, new Set(['web']));
  assert.ok(!edges.some(({ from }) => from === 'service:web'));
  assert.ok(nodes.some(({ id }) => id === 'service:orders'));
});
