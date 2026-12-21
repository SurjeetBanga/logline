import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ingestion } from '../capture/ingestion';
import { LogSiteIndex, extractLogSites } from '../core/code/log-sites';
import { LogStore } from '../core/log-store';
import { compileParsers } from '../core/text-parsers';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const { ParserRules } = withVscode(fake.vscode, () => require('./parser-rules') as typeof import('./parser-rules'));

function rules() {
  const store = new LogStore();
  const ingestion = new Ingestion(store, () => {});
  const logSites = new LogSiteIndex();
  const capture = (line: string, server = 'api') =>
    ingestion.accept(line, 'terminal', { serverId: server, server, sessionId: 'run' });
  return { store, ingestion, logSites, capture, rules: new ParserRules({ store, ingestion, logSites }) };
}

test('a preview reads the newest plain-text lines of the source the form was opened from', () => {
  const { capture, rules: parserRules } = rules();
  capture('took 12ms');
  capture('{"msg":"json is never read"}');
  capture('took 40ms\n    at frame (a.js:1:1)');
  capture('took 99ms', 'web');
  const preview = parserRules.preview({ name: 't', pattern: '^took (?<durationMs>\\d+)ms$' }, 'took 5ms', 'api');
  assert.equal(preview.total, 2);
  assert.equal(preview.matched, 2, 'a joined trace is read by its first line');
  assert.deepEqual(preview.groups, [{ name: 'durationMs', start: 5, end: 6 }]);
  assert.equal(parserRules.preview({ name: 't', pattern: '^took (?<d>\\d+)ms$' }, 'took 5ms').total, 3);
});

test('a saved rule goes to the workspace settings, replacing one of the same name', async () => {
  fake.settings.clear();
  fake.workspace.folders = ['/work'];
  const { rules: parserRules } = rules();
  fake.settings.set(
    'logline.parsers',
    [
      { name: 'old', pattern: '(?<a>.)', note: 'kept' },
      { name: 'wip', pattern: '' },
      { name: 'mine', pattern: '(?<b>.)' },
      { name: 'old', pattern: '(?<copy>.)' },
    ],
    'workspace',
  );
  const saved = await parserRules.save({ name: 'mine', pattern: '(?<c>.)', source: 'api' });
  assert.deepEqual(saved, {
    ok: true,
    text: 'Updated "mine" in your workspace settings. It reads lines captured from now on.',
  });
  assert.deepEqual(
    fake.settings.get('logline.parsers'),
    [
      { name: 'old', pattern: '(?<a>.)', note: 'kept' },
      { name: 'wip', pattern: '' },
      { name: 'mine', pattern: '(?<c>.)', source: 'api' },
      { name: 'old', pattern: '(?<copy>.)' },
    ],
    'every other entry stays as written, in its place',
  );
  assert.equal(fake.settings.updates.at(-1)?.scope, 'workspace');
  // The workspace's first rule brings the user's with it, as its list replaces theirs.
  fake.settings.clear();
  fake.settings.set('logline.parsers', [{ name: 'yours', pattern: '(?<a>.)' }], 'global');
  const first = await parserRules.save({ name: 'mine', pattern: '(?<c>.)' });
  assert.match(first.text, /^Saved "mine" in your workspace settings, with a copy of the rules in your user settings/);
  assert.deepEqual(fake.settings.get('logline.parsers'), [
    { name: 'yours', pattern: '(?<a>.)' },
    { name: 'mine', pattern: '(?<c>.)' },
  ]);
  // Without a workspace, the user's settings.
  fake.workspace.folders = undefined;
  assert.match(
    (await parserRules.save({ name: 'new', pattern: '(?<d>.)' })).text,
    /^Saved "new" in your user settings/,
  );
  assert.equal(fake.settings.updates.at(-1)?.scope, 'global');
  fake.settings.writeError = new Error('read-only');
  assert.deepEqual(await parserRules.save({ name: 'x', pattern: '(?<e>.)' }), {
    ok: false,
    text: 'Could not save the rule: read-only',
  });
  fake.settings.clear();
});

test('a statement’s newest line opens the form, and the inspector names the rule that read a line', () => {
  const { capture, logSites, ingestion, rules: parserRules } = rules();
  const [site] = extractLogSites('src/orders.ts', 'logger.info(`order ${id} shipped in ${ms} ms`);');
  logSites.setFile('src/orders.ts', [site]);
  capture('order 1 shipped in 20 ms');
  const newest = capture('order 2 shipped in 31 ms');
  assert.deepEqual(parserRules.forSite(site.id), {
    sample: 'order 2 shipped in 31 ms',
    serverId: 'api',
    source: 'api',
  });
  assert.equal(parserRules.forSite('missing'), undefined);
  assert.equal(parserRules.formatOf(newest!), undefined);
  ingestion.setParsers(compileParsers([{ name: 'orders', pattern: '^order (?<order>\\d+) ' }]).parsers);
  // The line was read before the rule, which did not read it, so no format is named for it.
  assert.equal(parserRules.formatOf(newest!), undefined);
  const read = capture('order 3 shipped in 12 ms');
  assert.equal(parserRules.formatOf(read!), 'Parsing rule "orders"');
  ingestion.setParsers([]);
  assert.equal(parserRules.formatOf(read!), undefined, 'nor once the rule that read it is gone');
  // A rule that read an access log line names itself, not the access log format that would read it without the rule.
  ingestion.setParsers(compileParsers([{ name: 'access', pattern: '^(?<client>\\S+) ' }]).parsers);
  const access = capture('127.0.0.1 - - [20/Dec/2026:10:01:02 +0000] "GET /orders HTTP/1.1" 200 512');
  assert.equal(parserRules.formatOf(access!), 'Parsing rule "access"');
  ingestion.setParsers([]);
  assert.equal(parserRules.formatOf(access!), undefined);
});
