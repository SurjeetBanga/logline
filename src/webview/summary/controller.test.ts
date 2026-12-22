import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogStore } from '../../core/log-store';
import { clickOn, viewer, type Element } from '../../test/webview-harness';

/** Logs of three services: `payments`, `pay`, and `web`, whose last log has no duration. */
const store = new LogStore();
for (const [index, [service, durationMs]] of (
  [
    ['payments', 2700],
    ['payments', 900],
    ['pay', 40],
    ['web', undefined],
  ] as const
).entries())
  store.add({
    id: index + 1,
    level: index ? 'info' : 'error',
    message: 'served',
    timestampMs: 1000 + index * 1000,
    fields: { service, ...(durationMs === undefined ? {} : { durationMs }) },
  });

const BY_SERVICE = 'p95(durationMs) by service';
const click = (element: Element) => element.listeners.get('click')!();

/** The panel on a search, all levels and sources chosen, answered from the store. */
function panel(query: string, saved: Record<string, unknown> = {}) {
  const view = viewer({ query, levels: undefined, server: '', ...saved });
  const { get, messages, receive } = view;
  const requests = () => messages.filter((message) => message.type === 'aggregate');
  return {
    ...view,
    requests,
    /** Answers the newest request, as the host does, or with this. */
    answer(message: Record<string, unknown> = {}) {
      const request = requests().at(-1)!;
      receive({ type: 'aggregate', requestId: request.requestId, result: store.aggregate(request), ...message });
    },
    groups: () => get('summaryBody').querySelectorAll('.summary-group'),
    choose: (index: number) =>
      get('summaryBody').listeners.get('click')!(
        clickOn('tr[data-group]', { dataset: { group: String(index) } } as unknown as Element),
      ),
    actions: () => messages.filter((message) => message.type === 'panelAction').map((message) => message.action),
    shown: () => view.dom.body.dataset.summary,
    snapshot: (newest: number) =>
      receive({
        type: 'snapshot',
        generation: 1,
        newest,
        total: 4,
        retained: 4,
        discarded: 0,
        bytes: 0,
        maxBytes: 1,
        truncated: 0,
        columns: [],
        page: 0,
        pages: 1,
        matched: 4,
        requestId: messages.filter((message) => message.type === 'snapshot').at(-1)!.requestId,
      }),
  };
}

test('a search that ends in a summary shows it in place of the rows, and one without does not', () => {
  const { get, app, requests, answer, groups, shown, actions } = panel(`level:info OR level:error | ${BY_SERVICE}`);
  assert.equal(shown(), 'shown');
  assert.equal(get('summaryView').hidden, false);
  assert.equal(get('summaryNote').textContent, 'Counting…');
  assert.equal(requests().length, 1);
  assert.equal(requests()[0].query, `level:info OR level:error | ${BY_SERVICE}`);
  answer();
  assert.equal(get('summaryTitle').textContent, BY_SERVICE);
  assert.equal(get('summaryNote').textContent, '3 logs counted. 1 more matches but has no durationMs.');
  assert.deepEqual(
    groups().map((group) => group.textContent),
    ['payments', 'pay'],
  );
  const table = get('summaryBody').children[0];
  assert.equal(table.getAttribute('aria-label'), BY_SERVICE);
  assert.deepEqual(
    table.querySelectorAll('.summary-number').map((cell) => cell.textContent),
    ['2.70 s', '40 ms'],
  );
  assert.deepEqual(
    table.querySelectorAll('.summary-bar').map((bar) => bar.style.width),
    ['100.0%', '2.0%'],
  );
  assert.equal(get('summarySpoken').textContent, `${BY_SERVICE}: 2 groups`);
  assert.deepEqual(actions(), ['summary_show']);
  app.search.setQuery('level:error', true);
  assert.equal(shown(), undefined);
  assert.equal(get('summaryView').hidden, true);
});

test('Show logs shows the rows and leads back, asking again only when something changed', () => {
  const { get, app, requests, answer, shown } = panel(`| ${BY_SERVICE}`);
  answer();
  click(get('summaryRows'));
  assert.equal(shown(), 'rows');
  assert.equal(get('summaryRows').textContent, 'Show summary');
  assert.equal(get('summaryBody').hidden, true);
  assert.equal(get('summaryCopy').hidden, true);
  click(get('summaryRows'));
  assert.equal(shown(), 'shown');
  assert.equal(requests().length, 1, 'the same summary is shown again');
  click(get('summaryRows'));
  app.search.appendQuery('level:info');
  assert.equal(app.search.query(), `level:info | ${BY_SERVICE}`);
  assert.equal(shown(), 'rows', 'a filter added to the rows leaves them shown');
  assert.equal(requests().length, 1, 'the summary is not asked for while it is out of sight');
  click(get('summaryRows'));
  assert.equal(requests().length, 2);
  assert.equal(
    get('summaryNote').textContent,
    'Counting…',
    'the numbers of the other search are not shown for this one',
  );
  answer();
  assert.equal(get('summaryNote').textContent, '2 logs counted. 1 more matches but has no durationMs.');
});

test('choosing a group filters to its logs before the summary, and Back to all groups undoes it', () => {
  const { get, app, dom, answer, choose, shown, requests } = panel(`| ${BY_SERVICE}`);
  answer();
  choose(1);
  const chosen = `service:/^pay$/ exists:durationMs | ${BY_SERVICE}`;
  assert.equal(app.search.query(), chosen);
  assert.equal(shown(), 'rows');
  assert.equal(get('summaryNote').textContent, 'Logs of pay');
  assert.equal(get('summaryRows').textContent, 'Back to all groups');
  assert.equal(dom.activeElement, get('summaryRows'), 'the keyboard goes to the way back');
  click(get('summaryRows'));
  assert.equal(app.search.query(), `| ${BY_SERVICE}`);
  assert.equal(shown(), 'shown');
  assert.equal(requests().length, 1);
  choose(0);
  app.search.appendQuery('level:error');
  assert.equal(get('summaryRows').textContent, 'Show summary', 'a search changed since is not undone');
  click(get('summaryRows'));
  assert.match(app.search.query(), /level:error \|/);
  assert.equal(requests().length, 2);
});

test('a group that a filter cannot name stays put and says why', () => {
  const { get, app, answer, choose, shown } = panel('| count by service');
  const group = { values: ['x'.repeat(200)], truncated: true, value: 1, events: 1 };
  app.search.setQuery(`${'y'.repeat(100)} | count by service`, true);
  answer({ result: { ...store.aggregate({ query: '| count by service' }), groups: [group] } });
  choose(0);
  assert.equal(shown(), 'shown');
  assert.match(get('summaryStatus').textContent, /256-character/);
});

test('answers to an earlier search are dropped, and an error says why there is no result', () => {
  const { get, app, requests, receive, answer } = panel('| count by service');
  const first = requests()[0];
  app.search.setQuery('| count', true);
  receive({ type: 'aggregate', requestId: first.requestId, result: store.aggregate(first) });
  assert.equal(get('summaryNote').textContent, 'Counting…');
  answer({ result: undefined, error: 'Too long.' });
  assert.equal(get('summaryNote').textContent, 'Could not summarize these logs: Too long.');
  assert.equal(get('summaryCopy').hidden, true);
  const last = requests().at(-1)!;
  app.search.setQuery('', true);
  receive({ type: 'aggregate', requestId: last.requestId, result: store.aggregate(last) });
  assert.equal(get('summaryView').hidden, true);
});

test('one number has its chart, its value to copy, and is a count of 0 when nothing matches', async () => {
  const { get, app, answer, clipboard, actions } = panel('level:info | count');
  answer();
  const body = get('summaryBody');
  assert.equal(body.querySelector('.summary-big')!.textContent, '3');
  assert.equal(body.querySelector('.summary-name')!.textContent, 'count');
  assert.equal(body.querySelectorAll('.summary-slot').length, 30);
  assert.equal(body.querySelector('.summary-bars')!.getAttribute('aria-label'), 'count over 2s, from 0 to 1');
  assert.equal(get('summaryTitle').hidden, true);
  assert.equal(get('summaryNote').textContent, '', 'the number says it');
  assert.equal(get('summaryCopy').textContent, 'Copy value');
  click(get('summaryCopy'));
  await Promise.resolve();
  assert.deepEqual(clipboard, ['3']);
  assert.equal(get('summaryStatus').textContent, 'Copied');
  assert.deepEqual(actions(), ['summary_show', 'summary_copy']);
  app.search.setQuery('level:fatal | count', true);
  answer();
  assert.equal(body.querySelector('.summary-big')!.textContent, '0');
  assert.equal(body.querySelector('.summary-empty')!.textContent, 'No logs match this search.');
  app.search.setQuery('service:web | max(durationMs)', true);
  answer();
  assert.equal(body.querySelector('.summary-big'), undefined);
  assert.equal(body.querySelector('.summary-empty')!.textContent, '1 log matches, but it has no durationMs.');
  assert.equal(get('summaryTitle').hidden, false);
});

test('Copy table copies tab-separated rows with plain numbers', async () => {
  const { get, answer, clipboard } = panel(`| ${BY_SERVICE}`);
  answer();
  click(get('summaryCopy'));
  await Promise.resolve();
  assert.deepEqual(clipboard, ['service\tp95(durationMs)\tLogs\npayments\t2700\t2\npay\t40\t1']);
});

test('Show all asks for the rest and moves the keyboard to the first of them', () => {
  const { get, dom, answer, requests, groups } = panel('| count by service');
  answer({ result: store.aggregate({ query: '| count by service', limit: 1 }) });
  assert.match(get('summaryBody').querySelector('.summary-more')!.textContent, /^1 of 3 groups/);
  const all = get('summaryBody').querySelector('.link-button')!;
  assert.equal(all.textContent, 'Show all');
  all.focus();
  get('summaryBody').listeners.get('click')!(clickOn('#summaryAll', all));
  assert.equal(requests().at(-1)!.limit, 200);
  answer();
  assert.equal(groups().length, 3);
  assert.equal(dom.activeElement, groups()[1]);
  assert.equal(get('summaryBody').querySelector('.summary-more'), undefined);
});

test('the arrow keys, Home, and End go through the groups, and a refresh keeps the place', () => {
  const { get, dom, receive, answer, groups, requests } = panel('| count by service');
  answer();
  assert.deepEqual(
    groups().map((group) => group.tabIndex),
    [0, -1, -1],
  );
  const press = (key: string, extra = {}) => {
    let prevented = false;
    get('summaryBody').listeners.get('keydown')!({
      key,
      target: dom.activeElement,
      preventDefault: () => (prevented = true),
      ...extra,
    });
    return prevented;
  };
  const at = () => groups().indexOf(dom.activeElement!);
  groups()[0].focus();
  press('ArrowDown');
  assert.equal(at(), 1);
  press('End');
  press('ArrowDown');
  assert.equal(at(), 2, 'the last is the last');
  press('ArrowUp');
  assert.equal(at(), 1);
  assert.equal(press('Enter'), false);
  assert.equal(press('ArrowDown', { shiftKey: true }), false);
  const name = groups()[1].textContent;
  const result = store.aggregate({ query: '| count by service' });
  receive({
    type: 'aggregate',
    requestId: requests().at(-1)!.requestId,
    result: { ...result, groups: [result.groups[1], result.groups[0], result.groups[2]] },
  });
  assert.equal(groups()[0].textContent, name);
  assert.equal(at(), 0, 'the group moved, and the keyboard with it');
  press('Home');
  assert.equal(at(), 0);
});

test('it is asked for again as logs arrive, one timer at a time, and not while another tab or the rows show', () => {
  const { get, app, requests, answer, snapshot, timers } = panel('| count by service');
  answer();
  const fire = () => {
    const waiting = [...timers];
    for (const [id, run] of waiting) if (timers.delete(id)) run();
  };
  fire();
  snapshot(100);
  fire();
  assert.equal(requests().length, 1, 'nothing new');
  snapshot(101);
  snapshot(102);
  assert.equal(requests().length, 1, 'it waits its turn');
  fire();
  assert.equal(requests().length, 2);
  snapshot(103);
  fire();
  assert.equal(requests().length, 2, 'the answer before is still on its way');
  answer();
  get('summarySpoken').textContent = '';
  snapshot(104);
  fire();
  assert.equal(requests().length, 3);
  answer();
  assert.equal(get('summarySpoken').textContent, '', 'a refresh is not read out');

  app.views.show('analysis');
  snapshot(105);
  fire();
  assert.equal(requests().length, 3, 'another tab shows');
  app.views.show('logs');
  assert.equal(requests().length, 4, 'opened again, it catches up');
  answer();
  click(get('summaryRows'));
  snapshot(106);
  fire();
  assert.equal(requests().length, 4, 'the rows show');
  click(get('summaryRows'));
  assert.equal(requests().length, 5);
});

test('what Analyze shows the logs of are rows', () => {
  const { app, get, answer, shown } = panel('| count by service');
  answer();
  app.views.show('analysis');
  get('analysisContent').listeners.get('click')!({
    target: {
      closest: (wanted: string) =>
        wanted.includes('data-term') ? { dataset: { term: 'level:error' }, closest: () => undefined } : undefined,
    },
  });
  assert.equal(app.search.query(), 'level:error | count by service');
  assert.equal(shown(), 'rows');
});
