import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const { location, surfaces: surfaceModule } = withVscode(fake.vscode, () => ({
  location: require('./logs-location') as typeof import('./logs-location'),
  surfaces: require('./logs-surfaces') as typeof import('./logs-surfaces'),
}));

const registered: { dispose(): unknown }[] = [];

test.afterEach(() => {
  for (const disposable of registered.splice(0)) disposable.dispose();
});

function setup(version: string, setting?: string) {
  for (const disposable of registered.splice(0)) disposable.dispose();
  fake.commands.clear();
  fake.settings.clear();
  (fake.vscode as { version: string }).version = version;
  if (setting !== undefined) fake.settings.set('logline.preferredLocation', setting);
  const shown: string[] = [];
  const surfaces = new surfaceModule.LogsSurfaces({
    location: location.logsLocation,
    sideBar: surfaceModule.supportsSecondarySideBar(version),
    openEditor: () => void shown.push('editor'),
  });
  const original = surfaces.show.bind(surfaces);
  surfaces.show = async (id) => {
    shown.push(id ?? 'target');
    return original(id);
  };
  const opened: string[] = [];
  registered.push(...location.registerLogsLocation(surfaces, () => void opened.push('tab')));
  return { fake, shown, opened };
}

const contextValues = (_fake?: unknown) =>
  fake.commands.calls.filter(([id]) => id === 'setContext').map(([, key, value]) => [key, value]);

test('unknown values of the location setting read as the panel', () => {
  for (const [value, expected] of [
    [undefined, 'panel'],
    ['editor', 'editor'],
    ['secondarySideBar', 'secondarySideBar'],
    ['sidebar', 'panel'],
    [3, 'panel'],
  ] as const) {
    fake.settings.set('logline.preferredLocation', value);
    assert.equal(
      withVscode(fake.vscode, () => location.logsLocation()),
      expected,
    );
  }
});

test('the side bar context key follows the setting, where the version has the side bar', async () => {
  const side = setup('1.149.0', 'secondarySideBar');
  assert.deepEqual(contextValues(side.fake), [['logline.logsInSideBar', true]]);
  side.fake.settings.set('logline.preferredLocation', 'panel');
  side.fake.settings.fire('logline.preferredLocation');
  side.fake.settings.fire('logline.newestFirst');
  assert.deepEqual(contextValues(side.fake).at(-1), ['logline.logsInSideBar', false]);
  assert.equal(contextValues(side.fake).length, 2, 'only this setting');

  const old = setup('1.103.2', 'secondarySideBar');
  assert.deepEqual(contextValues(old.fake), [['logline.logsInSideBar', false]]);
});

test('Open Logs in Side Bar and Open Logs in Panel save the setting for every window and show that view', async () => {
  const { fake, shown } = setup('1.149.0');
  await fake.commands.run('logline.openLogsInSideBar');
  assert.deepEqual(fake.settings.updates, [
    { section: 'logline', key: 'preferredLocation', value: 'secondarySideBar', scope: 'global' },
  ]);
  assert.deepEqual(contextValues(fake).at(-1), ['logline.logsInSideBar', true]);
  assert.deepEqual(shown, ['side']);
  assert.deepEqual(fake.commands.executed.slice(-1), ['logline.logsSide.focus']);

  await fake.commands.run('logline.openLogsInPanel');
  assert.equal(fake.settings.updates.at(-1)?.value, 'panel');
  assert.deepEqual(contextValues(fake).at(-1), ['logline.logsInSideBar', false]);
  assert.deepEqual(shown, ['side', 'panel']);
  assert.deepEqual(fake.commands.executed.slice(-1), ['logline.logs.focus']);
});

test('Open Logs in New Tab opens the tab and leaves the setting alone', async () => {
  const { fake, opened } = setup('1.149.0', 'panel');
  await fake.commands.run('logline.openLogsInEditor');
  assert.deepEqual(opened, ['tab']);
  assert.deepEqual(fake.settings.updates, []);
});

test('on a VS Code without the side bar, Open Logs in Side Bar says to drag the tab, and offers the panel', async () => {
  const { fake, shown } = setup('1.103.2');
  fake.messages.clear();
  await fake.commands.run('logline.openLogsInSideBar');
  assert.deepEqual(fake.settings.updates, []);
  assert.equal(fake.messages.shown.length, 1);
  assert.match(fake.messages.shown[0].message, /Drag the Logs tab/);
  assert.deepEqual(shown, [], 'no answer, nothing shown');
});

test('choosing Show Logs from that message shows the panel', async () => {
  const { fake, shown } = setup('1.103.2');
  fake.messages.clear();
  fake.messages.answer = 'Show Logs';
  await fake.commands.run('logline.openLogsInSideBar');
  assert.deepEqual(fake.messages.shown[0].buttons, ['Show Logs']);
  assert.deepEqual(shown, ['panel']);
});
