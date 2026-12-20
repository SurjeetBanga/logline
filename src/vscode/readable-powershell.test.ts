import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type * as vscode from 'vscode';
import { FakeMemento, fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

type Integrated = (event: vscode.TerminalShellIntegrationChangeEvent) => unknown;
const integrated: Integrated[] = [];
/** Tell listeners a terminal brought up shell integration; one that is told stops listening. */
const fire = (terminal: unknown) => {
  for (const listener of integrated.slice()) listener(changed(terminal));
};
const changed = (terminal: unknown) =>
  ({ terminal, shellIntegration: {} }) as unknown as vscode.TerminalShellIntegrationChangeEvent;
const profiles = new Map<string, vscode.TerminalProfileProvider>();
const token = {} as vscode.CancellationToken;
class TerminalProfile {
  constructor(readonly options: vscode.TerminalOptions) {}
}
const fake = fakeVscode({
  TerminalProfile,
  env: { appRoot: '/app' },
  window: {
    registerTerminalProfileProvider: (id: string, provider: vscode.TerminalProfileProvider) => {
      profiles.set(id, provider);
      return { dispose: () => void profiles.delete(id) };
    },
    onDidChangeTerminalShellIntegration: (listener: Integrated) => {
      integrated.push(listener);
      return { dispose: () => void integrated.splice(integrated.indexOf(listener), 1) };
    },
  },
});
const { ReadablePowershell, DEFAULT_OFFER_KEY } = withVscode(
  fake.vscode,
  () => require('./readable-powershell') as typeof import('./readable-powershell'),
);

const SCRIPT = join(
  '/app',
  'out',
  'vs',
  'workbench',
  'contrib',
  'terminal',
  'common',
  'scripts',
  'shellIntegration.ps1',
);

function powershell(options: { platform?: NodeJS.Platform; files?: string[]; global?: FakeMemento } = {}) {
  const files = new Set(options.files ?? [SCRIPT]);
  const steps: string[] = [];
  const global = options.global ?? new FakeMemento();
  const instance = new ReadablePowershell({
    global,
    platform: options.platform ?? 'win32',
    exists: (path) => files.has(path),
    env: { PATH: '/bin' },
    record: (step) => steps.push(step),
  });
  return { instance, steps, global };
}

function reset(answer?: string) {
  fake.messages.clear();
  fake.messages.answer = answer;
  fake.terminals.length = 0;
  integrated.length = 0;
}

test("it is offered only on Windows, in an editor that ships VS Code's script", () => {
  assert.equal(powershell().instance.available(), true);
  assert.equal(powershell({ platform: 'darwin' }).instance.available(), false);
  assert.equal(powershell({ files: [] }).instance.available(), false);
  assert.equal(powershell({ files: [] }).instance.terminalOptions(), undefined);
});

test('it starts the PowerShell that could not be read, with the script loaded by Logline', () => {
  const { instance } = powershell();
  instance.remember('C:\\Windows\\System32\\cmd.exe');
  assert.equal(instance.terminalOptions()?.shellPath, 'powershell.exe', 'a shell that is not PowerShell is not kept');
  instance.remember('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
  const options = instance.terminalOptions()!;
  assert.equal(options.shellPath, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe');
  assert.deepEqual(options.shellArgs, [
    '-NoExit',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `try { . '${SCRIPT}' } catch {}`,
  ]);
});

test('the profile in the terminal list starts the same terminal', () => {
  const { instance } = powershell();
  const registration = instance.register();
  const profile = profiles.get('logline.powershell')!.provideTerminalProfile(token) as TerminalProfile;
  assert.equal(profile.options.shellPath, 'powershell.exe');
  registration.dispose();
  assert.throws(() => {
    powershell({ files: [] }).instance.register();
    profiles.get('logline.powershell')!.provideTerminalProfile(token);
  }, /needs Windows/);
});

test('a terminal that comes up readable is offered, once, for new terminals', async () => {
  reset('Use for New Terminals');
  const { instance, steps, global } = powershell();
  const opening = instance.open();
  assert.equal(fake.terminals.length, 1);
  assert.equal(fake.terminals[0].shown, true);
  fire({});
  fire(fake.terminals[0]);
  assert.equal(await opening, true);
  assert.match(fake.messages.info[0], /Logline can read this terminal.*PowerShell \(Logline\) for new terminals/);
  assert.equal(fake.settings.get('terminal.integrated.defaultProfile.windows'), 'PowerShell (Logline)');
  assert.deepEqual(steps, ['shown', 'accepted']);
  assert.equal(global.get(DEFAULT_OFFER_KEY), true);

  reset('Use for New Terminals');
  const again = powershell({ global }).instance.open();
  fire(fake.terminals[0]);
  await again;
  assert.deepEqual(fake.messages.info, [], 'asked once');
});

test('No Thanks keeps the default profile, and an unavailable profile says what to do instead', async () => {
  reset('No Thanks');
  fake.settings.values.clear();
  const { instance, steps } = powershell();
  const opening = instance.open();
  fire(fake.terminals[0]);
  await opening;
  assert.equal(fake.settings.get('terminal.integrated.defaultProfile.windows'), undefined);
  assert.deepEqual(steps, ['shown', 'never']);

  reset();
  assert.equal(await powershell({ files: [] }).instance.open(), false);
  assert.equal(fake.terminals.length, 0);
  assert.match(fake.messages.warnings[0], /needs Windows.*Run Command/);
});
