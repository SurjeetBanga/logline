import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTabName, tabOf } from './views';
import { viewer } from '../test/webview-harness';

test('views are tabs: one shows at a time, arrow keys move between visible tabs, and the panel remembers its tab', () => {
  const { get, app, messages, savedStates } = viewer(
    {},
    { snapshot: { doctor: { revision: 1, total: 1, findings: [] } } },
  );
  assert.equal(app.views.active(), 'logs');
  assert.equal(get('logsTab').attributes['aria-selected'], 'true');
  assert.equal(get('logsTab').tabIndex, 0);
  assert.equal(get('analyze').tabIndex, -1, 'only the selected tab is in the tab order');
  get('analyze').listeners.get('click')!();
  assert.equal(app.views.active(), 'analysis');
  assert.equal(get('analysisView').hidden, false);
  assert.equal(get('logsView').hidden, true);
  assert.equal(messages.at(-1)?.type, 'analysis');
  assert.equal(savedStates.at(-1)?.view, 'analysis');
  // Analyze follows the filter while it is shown.
  app.search.setQuery('status:500', true);
  assert.deepEqual(
    messages.slice(-2).map((message) => [message.type, message.query]),
    [
      ['snapshot', 'status:500'],
      ['analysis', 'status:500'],
    ],
  );
  // Metrics has no data, so its tab is hidden and the arrow keys pass over it.
  get('metrics').hidden = true;
  get('doctor').hidden = false;
  const key = (tab: string, name: string) => get(tab).listeners.get('keydown')!({ key: name, preventDefault() {} });
  key('analyze', 'ArrowRight');
  assert.equal(app.views.active(), 'traces');
  assert.equal(get('traces').focusCalls.length, 1);
  key('traces', 'ArrowRight');
  assert.equal(app.views.active(), 'aiCalls', 'the AI tab is always there');
  key('aiCalls', 'ArrowRight');
  assert.equal(app.views.active(), 'doctor', 'Metrics is skipped');
  key('doctor', 'ArrowRight');
  assert.equal(app.views.active(), 'connection');
  key('connectionTab', 'ArrowRight');
  assert.equal(app.views.active(), 'logs', 'the last tab wraps to the first');
  assert.equal(get('doctor').hidden, true, 'the Issues tab hides again once its view is left');
  get('doctor').hidden = false;
  key('logsTab', 'End');
  assert.equal(app.views.active(), 'connection');
  key('connectionTab', 'Home');
  assert.equal(app.views.active(), 'logs');
  assert.equal(savedStates.at(-1)?.view, undefined, 'the default tab is not stored');

  const reopened = viewer({ view: 'traces' });
  assert.equal(reopened.app.views.active(), 'traces');
  assert.equal(
    reopened.messages.some((message) => message.type === 'traces'),
    true,
    'the list loads',
  );
  assert.equal(viewer({ view: 'trace' }).app.views.active(), 'logs', 'a single trace is not restored');
  // A tab that appears only with data reopens once the first snapshot shows it.
  const restored = viewer(
    { view: 'metrics' },
    { hidden: ['metrics'], snapshot: { metrics: { series: 1, revision: 1 } } },
  );
  assert.equal(restored.app.views.active(), 'metrics');
  assert.equal(restored.messages.at(-1)?.type, 'metrics', 'the list loads');
  const empty = viewer({ view: 'metrics' }, { hidden: ['metrics'] });
  assert.equal(empty.app.views.active(), 'logs', 'a tab without data falls back to Logs');
  assert.notEqual(empty.savedStates.at(-1)?.view, 'logs', 'and the remembered tab is kept for next time');
  assert.equal(viewer({ view: 'aiCalls' }).app.views.active(), 'aiCalls', 'the AI tab reopens at once');
});

test('the views are one per tab: a trace or a conversation is not a view of its own', () => {
  const { app, dom, get } = viewer({}, { snapshot: { aiCalls: { calls: 3, revision: 1 } } });
  for (const name of ['trace', 'aiCall']) assert.equal(isTabName(name), false, `${name} is not a view`);
  assert.equal(tabOf('aiCalls'), 'aiCalls', 'a view is its own tab');
  assert.equal(app.views.active(), 'logs');
  get('traces').listeners.get('click')!();
  app.traceView.show('abc');
  assert.equal(app.views.active(), 'traces', 'a waterfall belongs to the Requests tab');
  assert.equal(dom.body.dataset.view, 'traces');
  assert.equal(dom.body.dataset.subview, undefined);
  get('aiCalls').listeners.get('click')!();
  assert.equal(app.views.active(), 'aiCalls');
  assert.equal(dom.body.dataset.subview, undefined);
});

test('a search from the editor can open Analyze on its result, as Needs attention does for its errors', () => {
  const { app, receive, messages, flushFrames, get } = viewer();
  const snapshot = (extra: Record<string, unknown>) =>
    receive({
      type: 'snapshot',
      generation: 1,
      newest: 0,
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
  snapshot({ applyQuery: 'level:error' });
  flushFrames();
  assert.equal(app.views.active(), 'logs', 'a search alone stays on Logs');
  snapshot({ applyQuery: 'level:>=error -serverId:agent:*', openView: 'analysis' });
  flushFrames();
  assert.equal(get('search').value, 'level:>=error -serverId:agent:*');
  assert.equal(app.views.active(), 'analysis');
  const asked = messages.filter((message) => message.type === 'analysis').at(-1) as { query?: string } | undefined;
  assert.equal(asked?.query, 'level:>=error -serverId:agent:*', 'Analyze reads the search it was opened with');
});
