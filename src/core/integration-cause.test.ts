import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  causeText,
  editorCli,
  fixLabel,
  injectableArgs,
  integrationCause,
  integrationRemedy,
  parseProbe,
  POWERSHELL_PROBE,
  type PowershellFacts,
  profileLine,
  profileAllowed,
  runsProfile,
} from './integration-cause';

const ready: PowershellFacts = { version: '7.4', languageMode: 'FullLanguage', policy: 'RemoteSigned', profiles: [] };

test('VS Code adds shell integration to PowerShell started plainly, or with only -Login and -NoLogo', () => {
  for (const args of [undefined, [], ['-NoLogo'], ['-nol'], '-l', ['-Login'], ['-NoLogo', '-Login'], ['-l', '-nol']])
    assert.equal(injectableArgs(args), true, JSON.stringify(args));
  for (const args of [
    ['-NoProfile'],
    ['-NoExit', '-Command', '& { Import-Module DevShell }'],
    ['-ExecutionPolicy', 'Bypass'],
    ['-Login', '-NoProfile'],
    ['-NoLogo', '-NoLogo', '-Login'],
    '-File',
  ])
    assert.equal(injectableArgs(args), false, JSON.stringify(args));
});

test('the probe asks for plain lines and runs no script, and its answer is read back', () => {
  assert.doesNotMatch(POWERSHELL_PROBE, /\.ps1|ConvertTo-Json/);
  const facts = parseProbe(
    [
      'version=5.1',
      'mode=FullLanguage',
      'policy=Restricted',
      'machine=Undefined',
      'user=Undefined',
      'profile=C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\profile.ps1',
      'profile=',
      'profile=C:\\Users\\me\\Documents\\WindowsPowerShell\\Microsoft.PowerShell_profile.ps1',
      'garbage line',
    ].join('\r\n'),
  );
  assert.deepEqual(facts, {
    version: '5.1',
    languageMode: 'FullLanguage',
    policy: 'Restricted',
    machinePolicy: 'Undefined',
    userPolicy: 'Undefined',
    profiles: [
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\profile.ps1',
      'C:\\Users\\me\\Documents\\WindowsPowerShell\\Microsoft.PowerShell_profile.ps1',
    ],
  });
  assert.equal(parseProbe(''), undefined);
  assert.equal(parseProbe('The term is not recognized'), undefined);
});

test('the cause found is the most certain one', () => {
  const ps = (powershell: Partial<PowershellFacts>, args?: string[]) =>
    integrationCause({ shell: 'powershell', powershell: { ...ready, ...powershell }, ...(args ? { args } : {}) });
  assert.equal(integrationCause({ shell: 'powershell', settingOff: true, powershell: ready }), 'setting_off');
  assert.equal(integrationCause({ shell: 'posix', settingOff: true }), 'setting_off');
  assert.equal(integrationCause({ shell: 'cmd' }), 'no_support');
  assert.equal(integrationCause({ shell: 'posix' }), 'unknown');
  assert.equal(
    ps({ policy: 'Restricted' }, ['-NoProfile']),
    'custom_args',
    'arguments of its own come before the policy',
  );
  assert.equal(integrationCause({ shell: 'powershell', args: ['-NoProfile'] }), 'custom_args', 'without the probe too');
  // Under these no fix for the arguments would run.
  assert.equal(ps({ machinePolicy: 'Restricted' }, ['-NoExit', '-File', 'x']), 'group_policy');
  assert.equal(ps({ languageMode: 'ConstrainedLanguage' }, ['-NoExit', '-File', 'x']), 'constrained_language');
  assert.equal(integrationCause({ shell: 'powershell' }), 'unknown', 'nothing known without the probe');
  assert.equal(ps({ version: '5.0', policy: 'Restricted' }), 'old_powershell');
  assert.equal(ps({ version: '4.0' }), 'old_powershell');
  assert.equal(ps({ version: '5.1' }), 'unknown');
  assert.equal(ps({ languageMode: 'ConstrainedLanguage', policy: 'Restricted' }), 'constrained_language');
  assert.equal(ps({ machinePolicy: 'AllSigned', policy: 'AllSigned' }), 'group_policy');
  assert.equal(ps({ userPolicy: 'Restricted', policy: 'Restricted' }), 'group_policy');
  assert.equal(ps({ machinePolicy: 'RemoteSigned', policy: 'Restricted' }), 'execution_policy');
  assert.equal(ps({ policy: 'restricted' }), 'execution_policy');
  assert.equal(ps({ policy: 'Bypass' }), 'unknown');
});

test('each cause leads with the fix that works for it', () => {
  assert.deepEqual(integrationRemedy('setting_off', true), { fix: 'setting', powershell: false });
  assert.deepEqual(integrationRemedy('execution_policy', true), { powershell: true });
  assert.deepEqual(integrationRemedy('execution_policy', false), { powershell: false });
  assert.deepEqual(integrationRemedy('custom_args', true), { fix: 'profile', powershell: true });
  assert.deepEqual(integrationRemedy('custom_args', false, false), { powershell: false }, 'no profile to load it from');
  for (const cause of ['group_policy', 'constrained_language', 'old_powershell', 'no_support'] as const)
    assert.deepEqual(integrationRemedy(cause, true), { powershell: false }, `no terminal can fix ${cause}`);
  assert.deepEqual(integrationRemedy(undefined, true), { powershell: true });
  assert.deepEqual(integrationRemedy('unknown', false), { powershell: false });
  assert.equal(fixLabel('setting'), 'Turn On Shell Integration');
  assert.equal(fixLabel('profile'), 'Add to PowerShell Profile…');
});

test('a profile runs unless PowerShell is told not to run it', () => {
  assert.equal(runsProfile(undefined), true);
  assert.equal(runsProfile(['-NoExit', '-Command', 'Enter-VsDevShell']), true);
  assert.equal(runsProfile(['-NoProfile', '-Command', 'x']), false);
  assert.equal(runsProfile('-nop'), false);
});

test('the profile is no fix where an execution policy stops it, unless the terminal sets its own', () => {
  const restricted = { ...ready, policy: 'Restricted' };
  const own = ['-NoExit', '-Command', 'Enter-VsDevShell'];
  assert.equal(profileAllowed(restricted, own), false);
  assert.equal(profileAllowed(ready, own), true);
  assert.equal(profileAllowed(undefined, own), true);
  assert.equal(profileAllowed(ready, ['-NoProfile']), false);
  assert.equal(profileAllowed(restricted, ['-ExecutionPolicy', 'Bypass', ...own]), true);
  assert.equal(profileAllowed(restricted, '-NoExit -ep RemoteSigned -Command x'), true);
});

test('the profile line asks the editor where its script is, and does nothing outside its terminals', () => {
  assert.equal(
    profileLine('code'),
    `if ($env:TERM_PROGRAM -eq 'vscode') { try { . "$(code --locate-shell-integration-path pwsh)" } catch {} }`,
  );
  assert.equal(editorCli('Visual Studio Code'), 'code');
  assert.equal(editorCli('Visual Studio Code - Insiders'), 'code-insiders');
  assert.equal(editorCli('Cursor'), 'cursor');
  assert.equal(editorCli('Windsurf'), 'windsurf');
  assert.equal(editorCli('VSCodium'), 'codium');
  assert.equal(editorCli('Kiro'), 'kiro');
});

test('each cause Logline can tell has a sentence; the rest leave it to the general one', () => {
  assert.match(causeText('setting_off')!, /terminal\.integrated\.shellIntegration\.enabled/);
  assert.match(causeText('custom_args')!, /arguments of its own/);
  assert.match(causeText('group_policy')!, /Group Policy.*Run Command/);
  assert.match(causeText('constrained_language')!, /Constrained Language.*Run Command/);
  assert.match(causeText('execution_policy')!, /execution policy blocks scripts/);
  assert.match(
    causeText('old_powershell', '4.0')!,
    /5\.1 or later, and this is PowerShell 4\.0\. Install PowerShell 7/,
  );
  assert.match(causeText('old_powershell')!, /5\.1 or later\. Install/);
  assert.equal(causeText('unknown'), undefined);
  assert.equal(causeText('no_support'), undefined);
  assert.equal(causeText(undefined), undefined);
});
