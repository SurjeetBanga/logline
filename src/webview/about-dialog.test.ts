import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewer } from '../test/webview-harness';

test('About Logline is a dialog in the panel with the version, links, and a copy of the details', () => {
  const { get, receive, messages, timers, flushFrames } = viewer();
  const info = { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin arm64 25.0.0' };
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 0,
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
    openAbout: info,
  });
  flushFrames();
  assert.equal(get('aboutDialog').open, true, 'the Command Palette or More actions opens it');
  assert.equal(get('aboutVersion').textContent, 'v1.20.0');
  assert.equal(get('aboutEditor').textContent, 'Visual Studio Code 1.99.0');
  assert.equal(get('aboutSystem').textContent, 'Darwin arm64 25.0.0');
  for (const [id, action] of [
    ['aboutWhatsNew', 'whatsNew'],
    ['aboutSponsor', 'sponsor'],
    ['aboutAuthor', 'author'],
    ['aboutGithub', 'github'],
    ['aboutIssue', 'issue'],
  ]) {
    get(id).listeners.get('click')!();
    assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aboutAction', action });
  }
  const pending = new Set(timers.keys());
  const copyTimers = () => [...timers.keys()].filter((id) => !pending.has(id));
  get('aboutCopy').listeners.get('click')!();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'aboutAction', action: 'copy' });
  assert.equal(get('aboutCopy').textContent, 'Copied');
  // Copying again restarts the moment Copied shows, instead of a second timer cutting it short.
  const first = copyTimers();
  get('aboutCopy').listeners.get('click')!();
  assert.equal(copyTimers().length, 1);
  assert.notDeepEqual(copyTimers(), first);
  timers.get(copyTimers()[0])!();
  assert.equal(get('aboutCopy').textContent, 'Copy');
  get('aboutClose').listeners.get('click')!();
  assert.equal(get('aboutDialog').open, false);
});

test('a pending Copied reset is cancelled when the panel is disposed', () => {
  const { get, receive, app, timers, flushFrames } = viewer();
  receive({
    type: 'snapshot',
    generation: 1,
    newest: 0,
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
    openAbout: { version: '1.20.0', editor: 'Visual Studio Code 1.99.0', system: 'Darwin' },
  });
  flushFrames();
  const pending = new Set(timers.keys());
  get('aboutCopy').listeners.get('click')!();
  assert.equal([...timers.keys()].filter((id) => !pending.has(id)).length, 1);
  app.dispose();
  assert.deepEqual(
    [...timers.keys()].filter((id) => !pending.has(id)),
    [],
  );
});
