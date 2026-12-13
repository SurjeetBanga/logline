import assert from 'node:assert/strict';
import test from 'node:test';
import type * as vscode from 'vscode';
import { SessionRegistry } from '../capture/session-registry';
import type { SessionSummary } from '../core/types';
import { fakeVscode, partial, Uri } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

function setup(terminals = true) {
  const fake = fakeVscode();
  fake.workspace.folders = ['/work/app'];
  // The module keeps the `vscode` it was loaded with, so each test loads its own.
  delete require.cache[require.resolve('./markers')];
  const { PanelMarkers, markableFile } = withVscode(
    fake.vscode,
    () => require('./markers') as typeof import('./markers'),
  );
  const registry = new SessionRegistry();
  let changes = 0;
  const settings = new Map<string, unknown>();
  const markers = new PanelMarkers(
    { get: (key: string, fallback: unknown) => (settings.has(key) ? settings.get(key) : fallback) } as never,
    registry,
    () => terminals,
    () => changes++,
  );
  const save = (path: string) =>
    fake.events.onDidSaveTextDocument.fire(partial<vscode.TextDocument>({ uri: Uri.file(path) }));
  return { markers, registry, settings, save, markableFile, changes: () => changes };
}
const record = (id: string, serverId: string, sourceKind: SessionSummary['sourceKind'] = 'process') =>
  ({ id, serverId, server: 'api', sourceKind, status: 'running', startedAt: 1 }) as SessionSummary;

test('markable files are workspace code outside node_modules and dot-folders', () => {
  const { markableFile } = setup();
  assert.equal(markableFile('src/checkout.ts'), true);
  assert.equal(markableFile('checkout.ts'), true);
  assert.equal(markableFile('node_modules/x/index.js'), false);
  assert.equal(markableFile('.git/config'), false);
  assert.equal(markableFile('src/.cache/a.ts'), false);
  assert.equal(markableFile('../outside.ts'), false);
  assert.equal(markableFile('.eslintrc'), true, 'a dotfile at the top is code');
});

test('saving a workspace file adds one marker, within two seconds only once, and the setting turns it off', () => {
  const { markers, settings, save } = setup();
  save('/work/app/src/checkout.ts');
  save('/work/app/src/cart.ts');
  save('/work/app/node_modules/x/a.js');
  save('/elsewhere/a.ts');
  assert.deepEqual(
    markers.list().map((marker) => marker.label),
    ['Saved checkout.ts'],
  );
  markers.clear();
  settings.set('markers.onSave', false);
  save('/work/app/src/checkout.ts');
  assert.equal(markers.list().length, 0);
});

test('saving marks only while capturing: terminals on, or a running source', () => {
  const off = setup(false);
  off.save('/work/app/a.ts');
  assert.equal(off.markers.list().length, 0);
  off.registry.records.set('r1', record('r1', 's1'));
  off.save('/work/app/a.ts');
  assert.equal(off.markers.list().length, 1);
});

test('a run that starts again after an earlier run of its source adds a restart marker', () => {
  const { markers, registry } = setup();
  registry.records.set('r1', record('r1', 's1'));
  assert.equal(markers.list().length, 0);
  registry.records.set('r2', record('r2', 's1'));
  assert.deepEqual(
    markers.list().map((marker) => marker.label),
    ['Run restarted · api'],
  );
  registry.records.set('t1', record('t1', 's2', 'terminal'));
  registry.records.set('t2', record('t2', 's2', 'terminal'));
  assert.equal(markers.list().length, 1, 'a terminal command is not a restart');
});
