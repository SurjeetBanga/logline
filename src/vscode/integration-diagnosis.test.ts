import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const fake = fakeVscode();
const { IntegrationDiagnosis, settingIsOff, terminalShell } = withVscode(
  fake.vscode,
  () => require('./integration-diagnosis') as typeof import('./integration-diagnosis'),
);

const PROBE = [
  'version=5.1',
  'mode=FullLanguage',
  'policy=Restricted',
  'machine=Undefined',
  'user=Undefined',
  'profile=C:\\Users\\me\\Documents\\WindowsPowerShell\\Microsoft.PowerShell_profile.ps1',
].join('\r\n');

function diagnosis(output: string | Error = PROBE, settingOff = false) {
  const runs: { file: string; args: string[] }[] = [];
  const found = new IntegrationDiagnosis({
    platform: 'win32',
    settingOff: () => settingOff,
    defaultShell: () => 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    run: async (file, args) => {
      runs.push({ file, args });
      if (output instanceof Error) throw output;
      return output;
    },
  });
  return { found, runs };
}

test('PowerShell is asked without its profile, once for each PowerShell, and its policy named', async () => {
  const { found, runs } = diagnosis();
  const terminal = { state: { shell: 'pwsh' }, creationOptions: { shellPath: 'powershell.exe' } };
  const result = await found.diagnose(terminal);
  assert.equal(result.cause, 'execution_policy');
  assert.equal(result.shell, 'powershell');
  assert.equal(result.powershell?.version, '5.1');
  assert.deepEqual(runs[0].args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(runs[0].file, 'powershell.exe');
  assert.equal(found.of(terminal), result, 'kept for the terminal');
  assert.equal(await found.diagnose(terminal), result);
  await found.diagnose({ creationOptions: { shellPath: 'POWERSHELL.EXE' } });
  assert.equal(runs.length, 1, 'the same PowerShell is asked once');
  await found.diagnose({});
  assert.equal(runs.length, 2, 'a terminal that names no shell is the default shell');
  assert.equal(runs[1].file, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe');
});

test("a terminal's own arguments, the setting, and a failed probe are causes or no cause", async () => {
  const custom = await diagnosis().found.diagnose({
    creationOptions: { shellPath: 'pwsh.exe', shellArgs: ['-NoExit', '-Command', 'Enter-VsDevShell'] },
  });
  assert.equal(custom.cause, 'custom_args');
  assert.deepEqual(custom.args, ['-NoExit', '-Command', 'Enter-VsDevShell']);

  const off = diagnosis(PROBE, true);
  assert.equal((await off.found.diagnose({ state: { shell: 'pwsh.exe' } })).cause, 'setting_off');
  assert.equal(off.runs.length, 0, 'nothing to ask PowerShell');

  assert.equal((await diagnosis(new Error('ENOENT')).found.diagnose({ state: { shell: 'pwsh' } })).cause, 'unknown');
  assert.equal((await diagnosis('nonsense').found.diagnose({ state: { shell: 'pwsh' } })).cause, 'unknown');
  assert.equal((await diagnosis().found.diagnose({ state: { shell: 'cmd.exe' } })).cause, 'no_support');
});

test('only Windows is asked, where PowerShell is the usual shell', async () => {
  const runs: string[] = [];
  const found = new IntegrationDiagnosis({
    platform: 'darwin',
    settingOff: () => false,
    run: async (file) => {
      runs.push(file);
      return PROBE;
    },
  });
  assert.equal((await found.diagnose({ state: { shell: '/bin/zsh' } })).cause, 'unknown');
  assert.deepEqual(runs, []);
});

test('each cause is counted once a session for each kind of shell', async () => {
  const { found } = diagnosis();
  const result = await found.diagnose({ state: { shell: 'powershell.exe' } });
  assert.equal(found.firstOf(result, 'windows_powershell'), true);
  assert.equal(found.firstOf(result, 'windows_powershell'), false);
  assert.equal(found.firstOf(result, 'pwsh'), true);
});

test('the setting is off only when it says false', () => {
  fake.settings.clear();
  assert.equal(settingIsOff(), false);
  fake.settings.set('terminal.integrated.shellIntegration.enabled', false);
  assert.equal(settingIsOff(), true);
  fake.settings.clear();
});

test("the PowerShell asked is the terminal's own executable, as VS Code names Windows PowerShell pwsh too", () => {
  const windows = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  assert.equal(
    terminalShell({ state: { shell: 'pwsh' }, creationOptions: { shellPath: 'powershell.exe' } }, windows),
    'powershell.exe',
  );
  assert.equal(
    terminalShell({ state: { shell: 'pwsh' } }, windows),
    windows,
    'the default shell says which PowerShell',
  );
  assert.equal(terminalShell({ state: { shell: 'pwsh' } }, 'C:\\Windows\\System32\\cmd.exe'), 'pwsh');
  assert.equal(terminalShell({ state: { shell: 'bash' } }, windows), 'bash');
  assert.equal(
    terminalShell({ state: { shell: 'gitbash' }, creationOptions: { shellPath: 'C:\\x\\pwsh.exe' } }, windows),
    'gitbash',
    'a shell started inside another is the one judged',
  );
  assert.equal(terminalShell({}, windows), windows);
  assert.equal(terminalShell({}, undefined), undefined);
});
