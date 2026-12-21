import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeMemento, fakeVscode } from '../../test/vscode-fake';
import { withVscode } from '../../test/vscode-mock';

const fake = fakeVscode();
const ui = { said: fake.messages.warnings, commands: fake.commands.executed, opened: fake.opened };
const { IntegrationNotice, INTEGRATION_NOTICE_KEY, integrationHint } = withVscode(
  fake.vscode,
  () => require('./integration-notice') as typeof import('./integration-notice'),
);

const memento = () => new FakeMemento();
function reset(answer: string | undefined) {
  fake.messages.clear();
  fake.messages.answer = answer;
  fake.commands.clear();
  fake.opened.length = 0;
}

test('a terminal without shell integration is said once a window, with a way to capture anyway', async () => {
  reset('Run Command');
  const steps: string[] = [];
  const notice = new IntegrationNotice({ global: memento(), record: (step) => steps.push(step) });
  assert.equal(await notice.noIntegration('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), true);
  assert.match(ui.said[0], /cannot capture this terminal.*execution policy.*Run Command/);
  assert.deepEqual(ui.commands, ['logline.runCommand']);
  assert.equal(await notice.noIntegration('pwsh'), false, 'once a window');
  assert.deepEqual(steps, ['shown', 'accepted']);
});

test("Learn More opens the shell integration guide, and Don't Show Again lasts", async () => {
  reset('Learn More');
  await new IntegrationNotice({ global: memento() }).noIntegration(undefined);
  assert.deepEqual(ui.opened, ['https://code.visualstudio.com/docs/terminal/shell-integration']);

  fake.messages.answer = "Don't Show Again";
  const global = memento();
  const steps: string[] = [];
  await new IntegrationNotice({ global, record: (step) => steps.push(step) }).noIntegration('bash');
  assert.equal(global.stored.get(INTEGRATION_NOTICE_KEY), true);
  assert.equal(await new IntegrationNotice({ global }).noIntegration('bash'), false, 'not in a later window either');
  assert.deepEqual(steps, ['shown', 'never']);

  fake.messages.answer = undefined;
  const dismissed: string[] = [];
  await new IntegrationNotice({ global: memento(), record: (step) => dismissed.push(step) }).noIntegration('zsh');
  assert.deepEqual(dismissed, ['shown', 'dismissed']);
});

test('the hint fits the shell', () => {
  assert.match(integrationHint('C:\\Windows\\System32\\cmd.exe'), /Command Prompt has no shell integration/);
  assert.match(integrationHint('cmd'), /Command Prompt/);
  assert.match(integrationHint('C:/Program Files/PowerShell/7/pwsh.exe'), /execution policy/);
  assert.match(integrationHint('/bin/zsh'), /custom prompt/);
  assert.match(integrationHint(undefined), /custom prompt/);
});

test('a PowerShell that can be opened readable is offered first, and opens it', async () => {
  reset('Open PowerShell (Logline)');
  const steps: string[] = [];
  const notice = new IntegrationNotice({ global: memento(), record: (step) => steps.push(step), fixable: () => true });
  await notice.noIntegration('pwsh.exe');
  assert.match(
    ui.said[0],
    /PowerShell \(Logline\) loads shell integration for its own terminal and changes no setting/,
  );
  assert.deepEqual(ui.commands, ['logline.openReadablePowershell']);
  assert.deepEqual(steps, ['shown', 'accepted']);
});

test('with the cause found, the notice names it and leads with its fix', async () => {
  reset('Turn On Shell Integration');
  const notice = new IntegrationNotice({ global: memento(), fixable: () => true });
  const terminal = {};
  await notice.noIntegration('pwsh.exe', { cause: 'setting_off', terminal });
  assert.match(
    ui.said[0],
    /^Logline can't capture this terminal\. Its shell integration didn't start.*turned off in your settings/,
  );
  assert.deepEqual(fake.messages.buttons, [
    'Turn On Shell Integration',
    'Run Command',
    'Learn More',
    "Don't Show Again",
  ]);
  assert.deepEqual(ui.commands, ['logline.fixShellIntegration']);
  assert.equal(fake.commands.calls[0][1], terminal, 'the fix acts on the terminal the notice describes');

  reset(undefined);
  await new IntegrationNotice({ global: memento(), fixable: () => true }).noIntegration('pwsh.exe', {
    cause: 'custom_args',
  });
  assert.deepEqual(fake.messages.buttons, [
    'Open PowerShell (Logline)',
    'Add to PowerShell Profile…',
    'Run Command',
    'Learn More',
    "Don't Show Again",
  ]);

  reset(undefined);
  await new IntegrationNotice({ global: memento(), fixable: () => true }).noIntegration('powershell.exe', {
    cause: 'group_policy',
  });
  assert.match(ui.said[0], /Group Policy/);
  assert.deepEqual(fake.messages.buttons, ['Run Command', 'Learn More', "Don't Show Again"], 'no terminal can fix it');
});
