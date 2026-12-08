import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeServices,
  launchNames,
  packageManager,
  packageScripts,
  preferredRunnable,
  runnableId,
  scriptCommand,
  taskCommands,
  type Runnable,
} from './runnables';

const item = (name: string, origin: Runnable['origin']): Runnable => ({
  id: `${origin}:${name}`,
  name,
  origin,
  file: 'package.json',
});

test('packageManager reads the lockfile beside package.json', () => {
  assert.equal(packageManager(['pnpm-lock.yaml']), 'pnpm');
  assert.equal(packageManager(['yarn.lock']), 'yarn');
  assert.equal(packageManager(['bun.lockb']), 'bun');
  assert.equal(packageManager(['bun.lock']), 'bun');
  assert.equal(packageManager(['package-lock.json']), 'npm');
});

test('packageManager defaults to npm and prefers pnpm over yarn', () => {
  assert.equal(packageManager([]), 'npm');
  assert.equal(packageManager(['yarn.lock', 'pnpm-lock.yaml']), 'pnpm');
});

test('scriptCommand uses run for npm and bun only', () => {
  assert.equal(scriptCommand('npm', 'dev'), 'npm run dev');
  assert.equal(scriptCommand('bun', 'dev'), 'bun run dev');
  assert.equal(scriptCommand('yarn', 'dev'), 'yarn dev');
  assert.equal(scriptCommand('pnpm', 'start:dev'), 'pnpm start:dev');
});

test('scriptCommand quotes a script name with a space', () => {
  assert.equal(scriptCommand('npm', 'my script'), 'npm run "my script"');
  assert.equal(scriptCommand('yarn', 'my script'), 'yarn "my script"');
});

test('packageScripts keeps the order of the file', () => {
  const text = JSON.stringify({ scripts: { zeta: 'a', alpha: 'b', mid: 'c' } });
  assert.deepEqual(packageScripts(text), ['zeta', 'alpha', 'mid']);
});

test('packageScripts drops lifecycle scripts', () => {
  const scripts = {
    predev: 'a',
    dev: 'b',
    postdev: 'c',
    prepare: 'd',
    install: 'e',
    prepublishOnly: 'f',
    uninstall: 'g',
    build: 'h',
  };
  assert.deepEqual(packageScripts(JSON.stringify({ scripts })), ['dev', 'build']);
});

test('packageScripts drops empty and non-string values', () => {
  const scripts = { a: '', b: '   ', c: 5, d: null, e: { x: 1 }, f: 'ok' };
  assert.deepEqual(packageScripts(JSON.stringify({ scripts })), ['f']);
});

test('packageScripts gives none for invalid JSON or a missing or array scripts field', () => {
  assert.deepEqual(packageScripts('{ not json'), []);
  assert.deepEqual(packageScripts('{}'), []);
  assert.deepEqual(packageScripts('{"scripts":["dev"]}'), []);
  assert.deepEqual(packageScripts('{"scripts":"dev"}'), []);
  assert.deepEqual(packageScripts('null'), []);
});

test('composeServices lists only the services of a typical file', () => {
  const text = [
    'version: "3.8"',
    'services:',
    '  web:',
    '    image: nginx',
    '    ports:',
    '      - "80:80"',
    '  db:',
    '    image: postgres',
    '    volumes:',
    '      - data:/var/lib/postgresql',
    'volumes:',
    '  data:',
    'networks:',
    '  backend:',
  ].join('\n');
  assert.deepEqual(composeServices(text), ['web', 'db']);
});

test('composeServices skips comments and blank lines', () => {
  const text = 'services: # all of them\n\n  # the web app\n  web:\n    image: x\n\n  # the db\n  db:\n    image: y\n';
  assert.deepEqual(composeServices(text), ['web', 'db']);
});

test('composeServices reads quoted names and other indentation', () => {
  assert.deepEqual(composeServices('services:\n  "web":\n    image: x\n  \'api.v2\':\n    image: y\n'), [
    'web',
    'api.v2',
  ]);
  assert.deepEqual(
    composeServices('services:\n    web:\n        image: x\n        ports:\n            - 1\n    db:\n'),
    ['web', 'db'],
  );
});

test('composeServices gives none without a services block', () => {
  assert.deepEqual(composeServices('version: "3"\nvolumes:\n  data:\n'), []);
  assert.deepEqual(composeServices(''), []);
});

test('composeServices handles CRLF line endings', () => {
  assert.deepEqual(composeServices('services:\r\n  web:\r\n    image: x\r\n  db:\r\n    image: y\r\n'), ['web', 'db']);
});

test('launchNames lists compounds first and removes duplicates', () => {
  const configurations = [{ name: 'Server' }, { name: 'Client' }, { name: 'All' }];
  const compounds = [{ name: 'All' }, { name: 'Both' }];
  assert.deepEqual(launchNames(configurations, compounds), ['All', 'Both', 'Server', 'Client']);
});

test('launchNames skips entries without a usable name', () => {
  const configurations = [{ name: 'Ok' }, { type: 'node' }, { name: 5 }, { name: '  ' }, null];
  assert.deepEqual(launchNames(configurations), ['Ok']);
});

test('launchNames gives none for input that is not an array', () => {
  assert.deepEqual(launchNames(undefined), []);
  assert.deepEqual(launchNames({ name: 'x' }, 'y'), []);
});

test('taskCommands keeps shell and process tasks', () => {
  const tasks = [
    { label: 'build', type: 'shell', command: 'make' },
    { label: 'serve', type: 'process', command: 'node' },
  ];
  assert.deepEqual(taskCommands(tasks), [
    { label: 'build', command: 'make' },
    { label: 'serve', command: 'node' },
  ]);
});

test('taskCommands quotes the args that need it and keeps cwd', () => {
  const tasks = [
    {
      label: 'run',
      type: 'shell',
      command: 'node',
      args: ['server.js', '--name', 'my app', '--port=80', 3],
      options: { cwd: 'web' },
    },
  ];
  assert.deepEqual(taskCommands(tasks), [
    { label: 'run', command: 'node server.js --name "my app" --port=80', cwd: 'web' },
  ]);
});

test('taskCommands skips tasks that cannot be run on their own', () => {
  const tasks = [
    { label: 'all', type: 'shell', command: 'x', dependsOn: ['a'] },
    { label: 'nocommand', type: 'shell' },
    { type: 'shell', command: 'x' },
    { label: 'npm', type: 'npm', script: 'build' },
    { label: 'numeric', type: 'shell', command: 5 },
    null,
  ];
  assert.deepEqual(taskCommands(tasks), []);
});

test('taskCommands gives none for input that is not an array', () => {
  assert.deepEqual(taskCommands(undefined), []);
  assert.deepEqual(taskCommands({ label: 'a' }), []);
});

test('preferredRunnable picks a saved server first', () => {
  const list = [item('dev', 'npm'), item('Debug', 'launch'), item('api', 'server')];
  assert.equal(preferredRunnable(list)?.name, 'api');
});

test('preferredRunnable prefers dev, then start, among scripts', () => {
  assert.equal(preferredRunnable([item('start', 'npm'), item('dev', 'npm')])?.name, 'dev');
  assert.equal(preferredRunnable([item('build', 'npm'), item('start', 'npm')])?.name, 'start');
});

test('preferredRunnable ignores starter names that are not scripts', () => {
  const list = [item('dev', 'compose'), item('Debug', 'launch')];
  assert.equal(preferredRunnable(list)?.name, 'Debug');
});

test('preferredRunnable falls back to the first item, or none', () => {
  assert.equal(preferredRunnable([item('build', 'npm'), item('test', 'npm')])?.name, 'build');
  assert.equal(preferredRunnable([]), undefined);
});

test('runnableId joins origin, folder and name', () => {
  assert.equal(runnableId('npm', 'web', 'dev'), 'run:npm:web:dev');
  assert.equal(runnableId('compose', '', 'db'), 'run:compose::db');
});
