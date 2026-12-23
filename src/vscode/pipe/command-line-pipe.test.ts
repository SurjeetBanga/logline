import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { PipeCapture } from '../../capture/pipe-capture';
import type { PowershellFacts } from '../../core/integration-cause';
import { fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';
import { cmdLauncher, mentionsPipe, pathSetup, posixLauncher, type ShellFacts } from './launchers';

const focus: ((state: { focused: boolean }) => unknown)[] = [];
const fake = fakeVscode({
  window: {
    onDidChangeWindowState: (listener: (state: any) => unknown) => {
      focus.push(listener);
      return { dispose() {} };
    },
  },
});
const { CommandLinePipe, registerCommandLinePipe, PIPE_EXAMPLE } = withVscode(
  fake.vscode,
  () => require('./command-line-pipe') as typeof import('./command-line-pipe'),
);

const capture = { open: () => assert.fail('no command ran') } as unknown as PipeCapture;
function setup(
  t: TestContext,
  options: { shell?: string; platform?: NodeJS.Platform; facts?: PowershellFacts; path?: string } = {},
) {
  fake.messages.clear();
  fake.clipboard.written.length = 0;
  fake.commands.clear();
  Object.assign(fake.vscode.env!, { shell: options.shell ?? '/bin/zsh' });
  const home = mkdtempSync(join(tmpdir(), "logline o'home "));
  const source = join(home, 'bundle.js');
  writeFileSync(source, 'process.stdin.pipe(process.stdout); process.stderr.write(process.argv.slice(2).join("|"));');
  let failures = 0;
  const pipe = new CommandLinePipe({
    capture,
    source,
    home,
    platform: options.platform ?? 'linux',
    env: { PATH: options.path ?? '/usr/bin' },
    runtime: process.execPath,
    diagnosis: { probe: async () => options.facts },
    failed: () => failures++,
  });
  t.after(() => pipe.listener.stop());
  return { pipe, home, source, launcher: join(home, '.logline', 'bin', 'logline'), failures: () => failures };
}

test('setting up installs the command, and changes the profile only once its exact line was confirmed', async (t) => {
  const { pipe, home, launcher } = setup(t);
  // The setup is for a POSIX shell, whatever this runs on.
  const profile = posix.join(home, '.zshrc');
  writeFileSync(profile, 'alias x=y');
  const line = 'export PATH="$PATH:$HOME/.logline/bin"';

  await pipe.setUp();
  assert.equal(readFileSync(profile, 'utf8'), 'alias x=y', 'closing the question changes nothing');
  const [asked] = fake.messages.shown;
  assert.equal(asked.modal, true);
  assert.deepEqual(asked.buttons, ['Add to Profile', 'Copy Line']);
  assert.ok(asked.options!.detail!.includes(`end of ${profile}`));
  assert.ok(asked.options!.detail!.includes(line));
  assert.ok(asked.options!.detail!.includes(PIPE_EXAMPLE));
  assert.equal(pipe.listener.listening, true, 'this window listens at once');
  assert.ok(existsSync(launcher));

  fake.messages.answer = 'Copy Line';
  await pipe.setUp();
  assert.deepEqual(fake.clipboard.written, [line]);
  assert.equal(readFileSync(profile, 'utf8'), 'alias x=y');

  fake.messages.answer = (notice) => (notice.modal ? 'Add to Profile' : 'New Terminal');
  await pipe.setUp();
  assert.match(
    readFileSync(profile, 'utf8'),
    /^alias x=y\n\n# Added by Logline: .*\nexport PATH="\$PATH:\$HOME\/\.logline\/bin"\n$/,
  );
  assert.deepEqual(fake.commands.executed, ['workbench.action.terminal.new']);

  // Already there: it says how to use it, and adds nothing twice.
  fake.messages.clear();
  fake.messages.answer = 'Copy Example';
  const before = readFileSync(profile, 'utf8');
  await pipe.setUp();
  assert.match(fake.messages.info[0], /The logline command is ready/);
  assert.equal(fake.clipboard.written.at(-1), PIPE_EXAMPLE);
  assert.equal(readFileSync(profile, 'utf8'), before);
});

test('a profile that cannot be written is said, with the line copied', async (t) => {
  const { pipe, home } = setup(t);
  mkdirSync(join(home, '.zshrc'));
  fake.messages.answer = 'Add to Profile';
  await pipe.setUp();
  assert.match(fake.messages.warnings[0], /could not change .*The line was copied/);
  assert.match(fake.clipboard.written[0], /\.logline\/bin/);
});

test('a terminal command is left to the pipe only when its output surely comes here', async (t) => {
  const { pipe } = setup(t);
  const { folders } = fake.workspace;
  t.after(() => (fake.workspace.folders = folders));
  fake.workspace.folders = ['/work/shop'];
  const line = 'npm start 2>&1 | logline --name api';
  assert.equal(pipe.takes(line, '/work/shop'), false, 'nothing listens yet');
  await pipe.setUp();
  assert.equal(pipe.takes(line, '/work/shop/api'), true);
  assert.equal(pipe.takes(line, '/work/other'), false);
  assert.equal(pipe.takes(line, undefined), false);
  assert.equal(pipe.takes(`${line} --folder ../other`, '/work/shop'), false);
  assert.equal(pipe.takes('npm start', '/work/shop'), false);
  assert.equal(pipe.takes('npm start | logline', '/work/shop'), false, 'its errors reach only the terminal');
});

test('nothing listens until the command is installed, and removing it stops that', async (t) => {
  const { pipe, home, source, launcher, failures } = setup(t);
  await pipe.sync();
  assert.equal(pipe.listener.listening, false);
  assert.equal(existsSync(join(home, '.logline')), false, 'nothing is written before it is asked for');
  // Another window set it up, with an older program and another editor.
  mkdirSync(join(home, '.logline', 'bin'), { recursive: true });
  writeFileSync(launcher, 'old');
  await pipe.sync();
  await pipe.sync();
  assert.equal(pipe.listener.listening, true);
  assert.equal(readFileSync(join(home, '.logline', 'pipe.js'), 'utf8'), readFileSync(source, 'utf8'));
  assert.match(readFileSync(launcher, 'utf8'), /^#!\/bin\/sh/);
  rmSync(launcher);
  await pipe.sync();
  assert.equal(pipe.listener.listening, false);

  // An extension folder without its program: reported, not thrown.
  writeFileSync(launcher, 'old');
  rmSync(source);
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (text: string) => warnings.push(text);
  t.after(() => (console.warn = warn));
  await pipe.sync();
  assert.match(warnings[0], /could not start the command-line pipe/);
  await pipe.setUp();
  assert.match(fake.messages.errors[0], /could not install the logline command/);
  assert.equal(failures(), 2);
});

test('PowerShell is asked for its profile; one that would not run gets the line to copy', async (t) => {
  const profile = join(mkdtempSync(join(tmpdir(), 'logline-ps-')), 'profile.ps1');
  const shell = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const allowed = setup(t, { shell, platform: 'win32', facts: { policy: 'RemoteSigned', profiles: ['x', profile] } });
  fake.messages.answer = 'Add to Profile';
  await allowed.pipe.setUp();
  assert.match(readFileSync(profile, 'utf8'), /\n\$env:Path \+= ";\$HOME\\\.logline\\bin"\n$/);
  assert.ok(existsSync(`${allowed.launcher}.cmd`));

  const blocked = setup(t, { shell, platform: 'win32', facts: { policy: 'Restricted', profiles: [profile] } });
  fake.messages.answer = 'Copy Line';
  await blocked.pipe.setUp();
  assert.deepEqual(fake.messages.shown[0].buttons, ['Copy Line']);
  assert.match(fake.messages.info.at(-1)!, /Copied\. Add it to your PowerShell profile/);
});

test('registered, it follows the command being installed in another window', async (t) => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const { home, source, launcher } = setup(t);
  process.env.HOME = process.env.USERPROFILE = home;
  const disposables = registerCommandLinePipe(capture, source);
  t.after(() => {
    for (const disposable of disposables) disposable.dispose();
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  assert.ok(fake.commands.registered.has('logline.setUpPipe'));
  mkdirSync(join(home, '.logline', 'bin'), { recursive: true });
  writeFileSync(launcher, 'old');
  const file = join(home, '.logline', 'pipes', `${process.pid}.json`);
  focus.at(-1)!({ focused: false });
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(existsSync(file), false);
  focus.at(-1)!({ focused: true });
  for (let i = 0; i < 200 && !existsSync(file); i++) await new Promise((done) => setTimeout(done, 10));
  assert.ok(existsSync(file));
});

test(
  'the POSIX launcher runs the program with its arguments as given, and is a plain pipe without its editor',
  {
    skip: process.platform === 'win32' && 'needs a POSIX shell',
  },
  async (t) => {
    const { pipe, home, launcher } = setup(t);
    await pipe.setUp();
    assert.equal(statSync(launcher).mode & 0o777 & ~0o022, 0o755 & ~0o022);
    // NODE_OPTIONS of the project would otherwise load a module that is not there.
    const run = (...args: string[]) =>
      spawnSync(launcher, args, {
        input: 'a\u0000b',
        encoding: 'utf8',
        env: { ...process.env, NODE_OPTIONS: '--require ./missing.js' },
      });
    const ran = run('--name', 'my $(app) "x"');
    assert.deepEqual([ran.stdout, ran.stderr, ran.status], ['a\u0000b', '--name|my $(app) "x"', 0]);
    rmSync(join(home, '.logline', 'pipe.js'));
    const moved = run();
    assert.equal(moved.stdout, 'a\u0000b');
    assert.match(moved.stderr, /the editor that installed this command moved/);

    const script = join(home, 'launch');
    writeFileSync(script, posixLauncher('/no/such/editor', script));
    chmodSync(script, 0o755);
    assert.equal(spawnSync(script, { input: 'x', encoding: 'utf8' }).stdout, 'x');
    assert.match(posixLauncher('C:\\VS Code\\Code.exe', 'C:\\p.js'), /runtime='C:\/VS Code\/Code\.exe'/);
  },
);

test('the Windows launcher names user folders by their variables and reads nothing after the program', () => {
  const text = cmdLauncher(
    'C:\\Users\\Zoë\\AppData\\Local\\Programs\\Code\\100%\\Code.exe',
    'c:\\users\\zoë\\.logline\\pipe.js',
    { LOCALAPPDATA: 'C:\\Users\\Zoë\\AppData\\Local', USERPROFILE: 'C:\\Users\\Zoë' },
  );
  const lines = text.split('\r\n');
  assert.ok(lines.includes('set "LOGLINE_RUNTIME=%LOCALAPPDATA%\\Programs\\Code\\100%%\\Code.exe"'));
  assert.ok(lines.includes('set "LOGLINE_SCRIPT=%USERPROFILE%\\.logline\\pipe.js"'));
  assert.ok(lines.includes('"%LOGLINE_RUNTIME%" "%LOGLINE_SCRIPT%" %* & exit /b'));
  assert.doesNotMatch(text, /[^\x00-\x7f]/);
  assert.match(cmdLauncher('D:\\Code.exe', 'D:\\p.js', {}), /LOGLINE_RUNTIME=D:\\Code\.exe/);
});

test('each shell gets its own line and the file it reads', () => {
  const setupFor = (shell: string | undefined, more: Partial<ShellFacts> = {}) =>
    pathSetup({ shell, platform: 'linux', home: '/h', env: {}, exists: () => false, ...more });
  assert.equal(setupFor('/bin/bash').profile, '/h/.bashrc');
  assert.equal(setupFor('/bin/bash', { platform: 'darwin' }).profile, '/h/.bash_profile');
  assert.equal(
    setupFor('/bin/bash', { platform: 'darwin', exists: (path) => path === '/h/.profile' }).profile,
    '/h/.profile',
    'a new .bash_profile would hide the .profile there is',
  );
  assert.equal(setupFor('/bin/zsh', { env: { ZDOTDIR: '/z' } }).profile, '/z/.zshrc');
  assert.equal(setupFor('/bin/zsh', { env: { ZDOTDIR: '/tmp/code', USER_ZDOTDIR: '/z' } }).profile, '/z/.zshrc');
  assert.deepEqual(setupFor('/usr/bin/fish'), {
    line: 'set -gx PATH $PATH $HOME/.logline/bin',
    profile: '/h/.config/fish/config.fish',
  });
  assert.equal(setupFor(undefined).profile, '/h/.profile');
  assert.match(setupFor('/usr/bin/nu').note!, /the file nu reads/);
  assert.match(setupFor('/usr/bin/pwsh').line, /:\$HOME\/\.logline\/bin/);
  assert.match(setupFor('C:\\WINDOWS\\System32\\cmd.exe', { platform: 'win32' }).line, /^set "PATH=%PATH%;/);
  assert.match(setupFor(undefined, { platform: 'win32' }).note!, /PowerShell profile/);
  assert.equal(setupFor('C:\\Git\\bin\\bash.exe', { platform: 'win32', home: 'C:\\h' }).profile, 'C:\\h\\.bashrc');
  for (const text of ['export PATH=$PATH:~/.logline/bin', '$HOME\\.logline\\bin']) assert.ok(mentionsPipe(text));
  assert.equal(mentionsPipe(undefined), false);
});
