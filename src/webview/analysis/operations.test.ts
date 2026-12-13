import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OperationStat } from '../../core/log-analysis';
import { clickOn, viewer } from '../../test/webview-harness';

function stat(operation: string, extra: Partial<OperationStat> = {}): OperationStat {
  return {
    operation,
    count: 10,
    errors: 0,
    p50: 20,
    p95: 80,
    totalMs: 300,
    share: 0.25,
    status: { ok: 10, client: 0, server: 0 },
    query: `path:${operation.split(' ')[1]}`,
    ...extra,
  };
}
const operations = [
  stat('GET /orders/*', { count: 40, errors: 4, p95: 900, share: 0.6, slowest: { id: 7, ms: 900, traceId: 'abc123' } }),
  stat('POST /pay', { count: 5, p95: 300, share: 0.3 }),
  stat('GET /health', { count: 90, p95: 5, share: 0.1, query: undefined }),
];
const analysis = {
  rate: [{ bucket: 0, count: 5, anomalous: false }],
  errors: [{ bucket: 0, count: 1, anomalous: false }],
  latency: [],
  statusCodes: [],
  patterns: [],
  errorGroups: [],
  range: { from: 0, to: 1000 },
  summary: { events: 5, errors: 1, sources: 1, outside: 0 },
};

function open(list = operations, totals?: number) {
  const view = viewer();
  view.get('analyze').listeners.get('click')!();
  const answer = (items = list) => {
    const request = view.messages.filter((m) => m.type === 'analysis').at(-1)!;
    view.receive({
      type: 'analysis',
      requestId: request.requestId,
      analysis: {
        ...analysis,
        operations: items,
        ...(totals ? { totals: { patterns: 0, errorGroups: 0, newErrorGroups: 0, operations: totals } } : {}),
      },
    });
  };
  answer();
  return { ...view, answer, content: view.get('analysisContent') };
}
const names = (content: ReturnType<typeof open>['content']) =>
  content.querySelectorAll('.op-name').map((cell) => cell.textContent);

test('the Requests table lists each operation with its errors, latency, and share of time', () => {
  const { content } = open();
  assert.deepEqual(names(content), ['GET /orders/*', 'POST /pay', 'GET /health']);
  const first = content.querySelectorAll('.op-row')[0];
  assert.deepEqual(
    first.children.map((cell) => cell.textContent),
    ['GET /orders/*', '40', '10%', '20 ms', '900 ms', '60%'],
  );
  assert.equal(first.dataset.term, 'path:/orders/*');
  assert.equal(content.querySelectorAll('.op-row')[2].dataset.term, undefined, 'no query, no drill');
  assert.ok(content.querySelectorAll('.jump-chip').some((chip) => chip.textContent === 'Requests 3'));
});

test('fewer than three operations leave the table out', () => {
  const { content } = open(operations.slice(0, 2));
  assert.equal(content.querySelectorAll('.op-row').length, 0);
  assert.ok(!content.querySelectorAll('.jump-chip').some((chip) => chip.textContent.startsWith('Requests')));
});

test('a column heading sorts the rows, and the same heading again reverses them', () => {
  const { content } = open();
  const heading = (key: string) => content.querySelectorAll('.op-sort').find((item) => item.dataset.sort === key)!;
  const sorted = () => content.querySelectorAll('.op-head')[0].children.find((cell) => cell.attributes['aria-sort']);
  assert.equal(sorted()?.children[0].textContent, '% time');
  heading('operations|count').listeners.get('click')!();
  assert.deepEqual(names(content), ['GET /health', 'GET /orders/*', 'POST /pay']);
  assert.equal(sorted()?.attributes['aria-sort'], 'descending');
  heading('operations|count').listeners.get('click')!();
  assert.deepEqual(names(content), ['POST /pay', 'GET /orders/*', 'GET /health']);
  assert.equal(sorted()?.attributes['aria-sort'], 'ascending');
  heading('operations|operation').listeners.get('click')!();
  assert.deepEqual(names(content), ['GET /health', 'GET /orders/*', 'POST /pay']);
  heading('operations|p95').listeners.get('click')!();
  assert.deepEqual(names(content), ['GET /orders/*', 'POST /pay', 'GET /health']);
});

test('every row opens its requests in the Requests tab, with the slowest trace when it has one', () => {
  const { content, messages, get, app } = open();
  const buttons = content.querySelectorAll('.op-trace');
  assert.equal(buttons.length, 3);
  const orders = buttons.find((button) => button.dataset.operation === 'GET /orders/*')!;
  assert.match(orders.title, /recent requests of GET \/orders\/\* in the Requests tab, with its slowest trace/);
  messages.length = 0;
  get('analysisContent').listeners.get('click')!(clickOn('.op-trace', orders));
  assert.equal(app.views.active(), 'traces');
  assert.ok(
    messages.some((message) => message.type === 'traces' && message.operation === 'GET /orders/*'),
    'the Requests tab lists the operation',
  );
  assert.ok(
    messages.some((message) => message.type === 'trace' && message.traceId === 'abc123'),
    'the slowest trace is requested',
  );
  messages.length = 0;
  const pay = buttons.find((button) => button.dataset.operation === 'POST /pay')!;
  get('analysisContent').listeners.get('click')!(clickOn('.op-trace', pay));
  assert.ok(!messages.some((message) => message.type === 'trace'), 'no trace to open');
});

test('Show more asks for as many operations as the reader expanded to', () => {
  const many = Array.from({ length: 10 }, (_, index) => stat(`GET /r${index}`));
  const { content, messages } = open(many, 30);
  const more = content.querySelectorAll('.show-more').find((item) => item.dataset.more === 'operations')!;
  assert.match(more.textContent, /Show 10 more · 20 left/);
  more.listeners.get('click')!();
  assert.deepEqual(messages.filter((message) => message.type === 'analysis').at(-1)!.more, { operations: 20 });
});
