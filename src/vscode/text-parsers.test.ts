import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ingestion } from '../capture/ingestion';
import { LogStore } from '../core/log-store';
import type { ParserProblem } from '../core/text-parsers';
import { fakeVscode } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

const { applyParsers, problemText } = withVscode(
  fakeVscode().vscode,
  () => require('./text-parsers') as typeof import('./text-parsers'),
);

test('the setting reaches capture, and rules that cannot be used are reported once each change', () => {
  const ingestion = new Ingestion(new LogStore(), () => {});
  const reported: ParserProblem[][] = [];
  const settings = [
    { name: 'took', pattern: '^took (?<durationMs>\\d+)ms$' },
    { name: 'broken', pattern: '^\\d+$' },
  ];
  applyParsers({ get: <T>() => settings as T }, ingestion, (problems) => reported.push([...problems]));
  assert.deepEqual(ingestion.accept('took 5ms', 'terminal', { serverId: 'a', server: 'a', sessionId: 's' })?.fields, {
    durationMs: 5,
  });
  assert.deepEqual(
    reported.map((problems) => problems.map((problem) => problem.name)),
    [['broken']],
  );
  applyParsers({ get: <T>() => [] as T }, ingestion, (problems) => reported.push([...problems]));
  assert.equal(reported.length, 1, 'nothing to report');
});

test('the warning names each rule that cannot be used and the first one’s problem', () => {
  assert.equal(
    problemText([{ name: 'a', problem: 'The pattern has no named groups.' }]),
    'Logline cannot use the parsing rule "a". The pattern has no named groups.',
  );
  assert.equal(
    problemText([
      { name: 'a', problem: 'No groups.' },
      { name: 'b', problem: 'Invalid.' },
    ]),
    'Logline cannot use 2 parsing rules: "a", "b". "a": No groups.',
  );
});
