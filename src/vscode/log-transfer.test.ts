import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { fakeVscode, Uri } from '../test/vscode-fake';
import { withVscode } from '../test/vscode-mock';
import { LogStore } from '../core/log-store';
import { Ingestion } from '../capture/ingestion';
import { RuntimeState } from '../capture/runtime-state';

let target: Uri | undefined;
let snapshots = 0;
const fake = fakeVscode({
  workspace: {
    fs: {
      writeFile() {
        throw new Error('Native exports must stream');
      },
    },
  },
  window: {
    showSaveDialog: async () => {
      assert.equal(snapshots, 0, 'collect only after destination selection');
      return target;
    },
  },
});
fake.prompts.pick = (items: { format: string }[]) => items.find((item) => item.format === 'jsonl');
const errors = fake.messages.errors;
const { LogTransfer } = withVscode(fake.vscode, () => require('./log-transfer') as typeof import('./log-transfer'));

test('full export selects a destination before capture and streams a filtered redacted snapshot', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'logline-transfer-'));
  try {
    const store = new LogStore();
    const ingestion = new Ingestion(store, () => {});
    for (const serverId of ['api', 'worker'])
      ingestion.accept('{"message":"line","password":"secret"}', 'stdout', {
        serverId,
        server: serverId,
        sessionId: serverId,
      });
    const collect = store.exportEvents.bind(store);
    store.exportEvents = (request) => {
      snapshots++;
      return collect(request);
    };
    store.all = () => {
      throw new Error('Full exports must not clone retained history');
    };
    const transfer = new LogTransfer(
      store,
      { get: (_key, fallback) => fallback },
      ingestion,
      new RuntimeState(() => {}),
    );
    target = undefined;
    snapshots = 0;
    await transfer.exportLogs();
    assert.equal(snapshots, 0, 'cancelled destination does no export work');
    target = Uri.file(path.join(root, 'logs.jsonl'));
    fake.progress.cancelled = true;
    await transfer.exportLogs();
    assert.equal(snapshots, 0, 'cancelled progress does no export work');
    fake.progress.cancelled = false;
    await transfer.exportLogs({ serverId: 'api' });
    assert.equal(snapshots, 1);
    const text = await readFile(target.fsPath, 'utf8');
    assert.ok(!text.includes('secret'));
    assert.equal(JSON.parse(text).serverId, 'api');
    assert.equal(errors.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an export that cannot be written is reported for usage counts, without its message', async () => {
  const transfer = new LogTransfer(
    {} as any,
    { get: (_key: string, fallback: unknown) => fallback } as any,
    {} as any,
    {} as any,
  );
  const failures: string[] = [];
  transfer.failed = (area) => failures.push(area);
  snapshots = 0;
  target = Uri.from({ scheme: 'vscode-remote', path: '/report.md' });
  assert.equal(await transfer.saveExport('report', 'md', 'report'), false);
  assert.deepEqual(failures, ['export']);
});
