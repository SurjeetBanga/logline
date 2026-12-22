import assert from 'node:assert/strict';
import test from 'node:test';
import { Ingestion } from '../capture/ingestion';
import { LogStore } from '../core/log-store';
import { RuntimeState } from '../capture/runtime-state';
import { fakeVscode, Uri } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';

let format: 'jsonl' | 'json' | 'csv' | 'md' | undefined;
let destination: Uri | undefined;
let imported: Uri[] = [];
// What reached a file or the clipboard, in order.
const writes: string[] = [];
let failWrite = false;
let failRead = false;
const fake = fakeVscode({
  workspace: {
    fs: {
      writeFile: async (_uri: unknown, bytes: Uint8Array) => {
        if (failWrite) throw new Error('provider full');
        writes.push(Buffer.from(bytes).toString('utf8'));
      },
      readFile: async () => {
        if (failRead) throw new Error('provider read failed');
        return Buffer.from('{"message":"imported"}\n');
      },
    },
  },
  window: {
    showSaveDialog: async () => destination,
    showOpenDialog: async () => imported,
  },
  env: { clipboard: { writeText: async (text: string) => void writes.push(text) } },
});
fake.workspace.folders = ['/workspace'];
fake.prompts.pick = (items: { format: typeof format }[]) => items.find((item) => item.format === format);
const errors = fake.messages.errors;
const warnings = fake.messages.warnings;
const { LogTransfer } = withVscode(fake.vscode, () => require('./log-transfer') as typeof import('./log-transfer'));

function transfer() {
  const store = new LogStore();
  store.add({
    id: 1,
    serverId: 'api',
    sessionId: 'run',
    level: 'error',
    message: 'token=secret',
    raw: '{"message":"token=secret"}',
  });
  store.add({ id: 2, serverId: 'web', sessionId: 'run', level: 'info', message: 'other' });
  const settings = {
    get: <T>(key: string, fallback: T) => {
      if (key === 'redactExports') return true as T;
      if (key === 'redactionFields') return [] as T;
      if (key === 'redactionReplacement') return '[REDACTED]' as T;
      if (key === 'maxLineLength') return 65536 as T;
      return fallback;
    },
  };
  return {
    service: new LogTransfer(store, settings, new Ingestion(store, () => {}), new RuntimeState(() => {})),
    store,
  };
}

test('log transfer covers provider export, markdown/context/copy actions, and non-file imports', async () => {
  writes.length = 0;
  fake.messages.clear();
  failWrite = false;
  failRead = false;
  format = 'jsonl';
  destination = Uri.parse('mem:/export.jsonl');
  const { service, store } = transfer();
  await service.exportLogs({ serverId: 'api' });
  assert.ok(writes[0].includes('[REDACTED]'));
  assert.doesNotMatch(writes[0], /secret/);
  await service.copyFiltered({ serverId: 'api' });
  assert.ok(writes.some((value) => value.includes('"id":1')));
  writes.length = 0;
  await service.copyEvents([2, 1, 99]);
  assert.deepEqual(
    writes
      .at(-1)
      ?.trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { id: number }).id),
    [2, 1],
    'picked rows, one per line, those still retained',
  );
  assert.doesNotMatch(writes.at(-1)!, /secret/, 'redacted');
  format = 'md';
  let saved = '';
  service.saveExport = async (content) => {
    saved = content;
    return true;
  };
  await service.exportForAI({ serverId: 'api' });
  assert.match(saved, /# Logline incident context/);
  await service.exportContext([1, 99]);
  assert.match(saved, /# Logline context/);
  format = 'csv';
  await service.exportContext([1]);
  assert.match(saved, /id,timestamp/);
  imported = [Uri.parse('mem:/import.jsonl')];
  const timed: [number, number, string[]][] = [];
  service.imported = (ms, events, formats) => timed.push([ms, events, formats]);
  await service.importLogs();
  assert.equal(store.all().at(-1)?.message, 'imported');
  assert.equal(timed.length, 1, 'how long it took is reported for usage counts');
  assert.equal(timed[0][1], 1);
  assert.deepEqual(timed[0][2], ['jsonl']);
  imported = ['a.ndjson', 'b.jsonl', 'c.LOG', 'd.customer-name'].map((name) => Uri.parse(`mem:/${name}`));
  await service.importLogs();
  assert.deepEqual(timed[1][2], ['jsonl', 'text'], 'each kind once, and an unknown extension is only text');
  failRead = true;
  await service.importLogs();
  assert.match(warnings.at(-1)!, /provider read failed/);
  assert.deepEqual(timed.at(-1)![2], [], 'a file that could not be read names no kind');
  failWrite = true;
  const { service: failedService } = transfer();
  assert.equal(await failedService.saveExport('broken', 'jsonl', 'broken.jsonl'), false);
  assert.match(errors.at(-1)!, /provider full/);
});
