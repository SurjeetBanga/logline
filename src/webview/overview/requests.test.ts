import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OverviewRequestStat, OverviewRequests } from '../../protocol/overview';
import { setup, view } from '../../test/overview-harness';
import { REQUESTS_SHOWN, filterRequests, msText, statusKind } from './requests';

const stat = (operation: string, extra: Partial<OverviewRequestStat> = {}): OverviewRequestStat => ({
  operation,
  count: 1,
  status: 200,
  ms: 20,
  failed: false,
  slow: false,
  trace: false,
  ...extra,
});

const requests = (list: OverviewRequestStat[], total = list.length): OverviewRequests => ({
  list,
  total,
  failed: list.filter((item) => item.failed).length,
  slow: list.filter((item) => item.slow).length,
});

const mixed = requests([
  stat('POST /checkout', { status: 500, ms: 1240, count: 3, failed: true, slow: true, trace: true }),
  stat('GET /cart'),
  stat('GET /search', { status: 200, ms: 3000, slow: true }),
  stat('POST /login', { status: 401 }),
]);

const many = (count: number) => requests(Array.from({ length: count }, (_, i) => stat(`GET /route${'x'.repeat(i)}`)));

test('a duration is milliseconds under a second and seconds above', () => {
  assert.equal(msText(0), '0ms');
  assert.equal(msText(38.4), '38ms');
  assert.equal(msText(999), '999ms');
  assert.equal(msText(1000), '1.0s');
  assert.equal(msText(1240), '1.2s');
  assert.equal(msText(9949), '9.9s');
  assert.equal(msText(12_400), '12s');
});

test('a status is coloured as ok, a client error, or failed', () => {
  assert.equal(statusKind(stat('a')), 'ok');
  assert.equal(statusKind(stat('a', { status: undefined })), 'ok');
  assert.equal(statusKind(stat('a', { status: 404 })), 'warn');
  assert.equal(statusKind(stat('a', { status: 301 })), 'ok');
  assert.equal(statusKind(stat('a', { status: 200, failed: true })), 'bad');
  assert.equal(statusKind(stat('a', { status: 503, failed: true })), 'bad');
});

test('requests are filtered to the failed or the slow ones', () => {
  const names = (filter: 'all' | 'failed' | 'slow') => filterRequests(mixed, filter).map((item) => item.operation);
  assert.deepEqual(names('all'), ['POST /checkout', 'GET /cart', 'GET /search', 'POST /login']);
  assert.deepEqual(names('failed'), ['POST /checkout']);
  assert.deepEqual(names('slow'), ['POST /checkout', 'GET /search']);
});

test('the Requests section follows Errors and comes before Capture & usage, with its total as the badge', () => {
  const { overview, texts, key } = setup();
  overview.render(view({ requests: mixed }));
  const shown = texts();
  assert.ok(shown.indexOf('Errors') < shown.indexOf('Requests'));
  assert.ok(shown.indexOf('Requests') < shown.indexOf('Capture & usage'));
  assert.equal(key('section:requests').children.at(-1)?.textContent, '4');
});

test('with no requests there is no Requests section', () => {
  const { overview, texts, key } = setup();
  overview.render(view());
  assert.ok(!texts().includes('Requests'));
  assert.equal(key('section:requests'), undefined);
});

test('each request shows its status, route, count, and duration', () => {
  const { overview, key, all } = setup();
  overview.render(view({ requests: mixed }));
  const row = key('request:POST /checkout');
  assert.deepEqual(
    row.children.map((child) => child.textContent),
    ['500', 'POST /checkout', '×3', '1.2s'],
  );
  assert.equal(row.children[0].className, 'req-status bad');
  assert.equal(row.children[3].className, 'req-ms slow');
  assert.equal(row.title, 'POST /checkout\nstatus 500 · 1.2s · 3 times\nShow its logs');
  const cart = key('request:GET /cart');
  assert.equal(cart.children.length, 3, 'a single request shows no count');
  assert.equal(cart.children[2].className, 'req-ms');
  assert.equal(cart.title, 'GET /cart\nstatus 200 · 20ms · 1 time\nShow its logs');
  assert.equal(key('request:POST /login').children[0].className, 'req-status warn');
  assert.ok(all().length > 0);
});

test('a request without a status or duration shows a dash and no time', () => {
  const { overview, key } = setup();
  overview.render(view({ requests: requests([stat('GET /bare', { status: undefined, ms: undefined })]) }));
  const row = key('request:GET /bare');
  assert.deepEqual(
    row.children.map((child) => child.textContent),
    ['—', 'GET /bare'],
  );
  assert.equal(row.title, 'GET /bare\n1 time\nShow its logs');
});

test('clicking a request shows its logs, and its trace button opens its newest trace', () => {
  const { overview, key, click, posted } = setup();
  overview.render(view({ requests: mixed }));
  click('request:GET /cart');
  assert.deepEqual(posted.splice(0), [{ type: 'showRequest', operation: 'GET /cart' }]);
  const trace = key('trace:POST /checkout');
  assert.equal(trace.attributes['aria-label'], 'Open the trace of POST /checkout');
  assert.equal(trace.title, 'Open its newest trace');
  click('trace:POST /checkout');
  assert.deepEqual(posted, [{ type: 'showRequest', operation: 'POST /checkout', trace: true }]);
  assert.equal(key('trace:GET /cart'), undefined, 'only a request with a trace has the button');
});

test('rows without a trace keep a space where the trace button is when others have one', () => {
  const { overview, all } = setup();
  overview.render(view({ requests: mixed }));
  assert.equal(all().filter((node) => node.className === 'trace-space').length, 3);
  overview.render(view({ requests: requests([stat('GET /a'), stat('GET /b')]) }));
  assert.equal(all().filter((node) => node.className === 'trace-space').length, 0);
});

test('the chips show their counts, and the chosen one is pressed', () => {
  const { overview, key } = setup();
  overview.render(view({ requests: { ...mixed, total: 48 } }));
  const label = (name: string) => key(`requests:${name}`).children.map((child) => child.textContent);
  assert.deepEqual(label('all'), ['All', '48']);
  assert.deepEqual(label('failed'), ['Failed', '1']);
  assert.deepEqual(label('slow'), ['Slow', '2']);
  assert.equal(key('requests:all').attributes['aria-pressed'], 'true');
  assert.equal(key('requests:failed').attributes['aria-pressed'], 'false');
});

test('a chip narrows the rows and is saved with the panel state', () => {
  const { overview, key, click, saves } = setup();
  overview.render(view({ requests: mixed }));
  click('requests:failed');
  assert.ok(key('request:POST /checkout'));
  assert.equal(key('request:GET /cart'), undefined);
  assert.equal(key('requests:failed').attributes['aria-pressed'], 'true');
  assert.equal(key('requests:all').attributes['aria-pressed'], 'false');
  assert.equal(saves.at(-1)?.requestsFilter, 'failed');
  click('requests:slow');
  assert.ok(key('request:GET /search'));
  assert.equal(key('request:POST /login'), undefined);
  assert.equal(saves.at(-1)?.requestsFilter, 'slow');
  click('requests:all');
  assert.ok(key('request:POST /login'));
  assert.equal(saves.at(-1)?.requestsFilter, 'all');
});

test('a saved filter is used when the panel opens', () => {
  const { overview, key } = setup({ requestsFilter: 'slow' });
  overview.render(view({ requests: mixed }));
  assert.equal(key('requests:slow').attributes['aria-pressed'], 'true');
  assert.equal(key('request:GET /cart'), undefined);
});

test('a filter with no matches says so', () => {
  const { overview, texts, click } = setup();
  overview.render(view({ requests: requests([stat('GET /a')]) }));
  click('requests:failed');
  assert.ok(texts().includes('No failed requests'));
  click('requests:slow');
  assert.ok(texts().includes('No slow requests'));
  assert.ok(!texts().includes('No failed requests'));
});

test('only the first few requests are listed until Show more, and Show fewer folds them again', () => {
  const { overview, texts, key, keys, click } = setup();
  overview.render(view({ requests: many(REQUESTS_SHOWN + 5) }));
  const listed = () => keys().filter((name) => name.startsWith('request:')).length;
  assert.equal(listed(), REQUESTS_SHOWN);
  assert.ok(texts().includes('Show 5 more'));
  click('requests-more');
  assert.equal(listed(), REQUESTS_SHOWN + 5);
  assert.ok(texts().includes('Show fewer'));
  assert.ok(!texts().includes('Show 5 more'));
  click('requests-more');
  assert.equal(listed(), REQUESTS_SHOWN);
  assert.ok(key('requests-more'));
});

test('a list that fits has no Show more, and changing the filter folds an opened list', () => {
  const { overview, keys, click } = setup();
  overview.render(view({ requests: many(REQUESTS_SHOWN) }));
  assert.equal(keys().includes('requests-more'), false);
  overview.render(view({ requests: many(REQUESTS_SHOWN + 3) }));
  click('requests-more');
  click('requests:all');
  assert.equal(keys().filter((name) => name.startsWith('request:')).length, REQUESTS_SHOWN);
});
