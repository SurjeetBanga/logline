import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer, type Element } from '../test/webview-harness';

const from = Date.parse('2026-10-04T12:00:00Z');
const analysis = {
  rate: [{ bucket: 0, count: 10, anomalous: false }],
  errors: [{ bucket: 0, count: 0, anomalous: false }],
  latency: [],
  statusCodes: [
    { code: '200', count: 8 },
    { code: '500', count: 2 },
  ],
  patterns: [],
  errorGroups: [],
  topValues: [],
  range: { from, to: from + 60000 },
  summary: { events: 10, errors: 0, sources: 1, outside: 0 },
};
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test('the panel says which tab it opened and how, and never the Logs tab it starts on and comes back to', () => {
  const { get, messages } = viewer();
  const opened = () => plain(messages.filter((message) => message.type === 'viewOpened'));
  assert.deepEqual(opened(), [], 'starting on Logs opens nothing');
  get('analyze').listeners.get('click')!();
  get('logsTab').listeners.get('click')!();
  assert.deepEqual(opened(), [{ type: 'viewOpened', view: 'analysis', from: 'tab' }]);
  // The search box's chart button opens Analyze with the search as a series.
  get('search').value = 'timeout';
  get('searchChart').listeners.get('click')!();
  assert.deepEqual(opened().at(-1), { type: 'viewOpened', view: 'analysis', from: 'search' });
  // Charting again while Analyze shows opens nothing new.
  get('searchChart').listeners.get('click')!();
  assert.equal(opened().length, 2);
});

test('a panel reopened on the tab it was left on says so', () => {
  const { messages } = viewer({ view: 'analysis' });
  assert.deepEqual(plain(messages.filter((message) => message.type === 'viewOpened')), [
    { type: 'viewOpened', view: 'analysis', from: 'restored' },
  ]);
});

test('what is done in Analyze is counted by name: a way into the logs, the Requests table, and a new series', () => {
  const view = viewer();
  view.get('analyze').listeners.get('click')!();
  const answer = () =>
    view.receive({
      type: 'analysis',
      requestId: view.messages.filter((message) => message.type === 'analysis').at(-1)!.requestId,
      analysis,
    });
  answer();
  const content = view.get('analysisContent');
  const actions = () => view.messages.filter((message) => message.type === 'panelAction').map((m) => m.action);
  const row = content.querySelectorAll('.bar-row')[1];
  content.listeners.get('click')!({ target: row });
  assert.deepEqual(actions(), ['analyze_drill']);

  // A row of the Requests table is a way into its logs too, counted apart.
  view.get('analyze').listeners.get('click')!();
  answer();
  const requests = Object.assign({} as Element, { dataset: { section: 'operations' } });
  const operation = {
    dataset: { term: 'operation:"GET /orders"' },
    closest: (selector: string) =>
      selector === '[data-section]' ? requests : selector === '[data-term], [data-source]' ? operation : undefined,
  };
  content.listeners.get('click')!({ target: operation });
  assert.deepEqual(actions(), ['analyze_drill', 'analyze_requests']);

  // A filter that would make the search too long is not added: the panel says so, stays in Analyze, counts nothing.
  view.get('analyze').listeners.get('click')!();
  answer();
  view.app.search.setQuery('x'.repeat(250));
  content.listeners.get('click')!({ target: operation });
  assert.deepEqual(actions(), ['analyze_drill', 'analyze_requests']);

  // Charting a search from the search box is counted as how Analyze opened, not as a series added in it.
  view.get('search').value = 'timeout';
  view.get('searchChart').listeners.get('click')!();
  assert.deepEqual(actions(), ['analyze_drill', 'analyze_requests']);
  // Charting a row of Analyze adds a series there.
  const charted = { dataset: { chart: 'level:error' } };
  content.listeners.get('click')!({
    target: { closest: (selector: string) => (selector === '[data-chart]' ? charted : undefined) },
  });
  assert.deepEqual(actions(), ['analyze_drill', 'analyze_requests', 'analyze_series']);
});
