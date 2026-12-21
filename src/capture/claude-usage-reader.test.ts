import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CODEX_SCAN_MS } from './codex-usage-reader';
import { ClaudeUsageReader } from './claude-usage-reader';

const reply = (id: string, at: number) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: new Date(at).toISOString(),
    message: { id, usage: { input_tokens: 10, cache_read_input_tokens: 30, output_tokens: 20 } },
  }) + '\n';

test("today's session files in every project are counted once, and older or removed ones are not", async () => {
  const root = mkdtempSync(join(tmpdir(), 'logline-claude-usage-'));
  try {
    const now = Date.now();
    let clock = now;
    const shop = join(root, 'projects', '-work-shop');
    const api = join(root, 'projects', '-work-api');
    mkdirSync(shop, { recursive: true });
    mkdirSync(api, { recursive: true });
    writeFileSync(join(shop, 'a.jsonl'), reply('msg_1', now));
    writeFileSync(join(api, 'b.jsonl'), reply('msg_2', now));
    // Last written before today: not read at all.
    const old = join(api, 'old.jsonl');
    writeFileSync(old, reply('msg_3', now));
    const yesterday = new Date(now - 86_400_000 * 2);
    utimesSync(old, yesterday, yesterday);
    writeFileSync(join(shop, 'notes.txt'), reply('msg_4', now));

    const reader = new ClaudeUsageReader({ claudeDirs: async () => [root], now: () => clock });
    // Two replies of 10 input, 30 cached, and 20 output tokens each.
    const first = await reader.poll();
    assert.deepEqual({ tokens: first.tokens, cachedShare: first.cachedShare }, { tokens: 120, cachedShare: 0.75 });

    // A reply written again under the same id counts once; a new one adds to the day.
    appendFileSync(join(shop, 'a.jsonl'), reply('msg_1', now) + reply('msg_5', now));
    assert.equal((await reader.poll()).tokens, 180);

    // A file gone at the next scan no longer counts.
    rmSync(join(api, 'b.jsonl'));
    clock += CODEX_SCAN_MS;
    assert.equal((await reader.poll()).tokens, 120);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('without a projects folder there is no usage', async () => {
  const reader = new ClaudeUsageReader({ claudeDirs: async () => [join(tmpdir(), 'logline-no-claude-here')] });
  assert.deepEqual(await reader.poll(), { tokens: 0, cachedShare: 0, models: {} });
});

test('each account kept in its own folder adds to the day', async () => {
  const root = mkdtempSync(join(tmpdir(), 'logline-claude-accounts-'));
  try {
    const now = Date.now();
    for (const [account, id] of [
      ['.claude-code', 'msg_1'],
      ['.claude-github', 'msg_2'],
    ]) {
      const project = join(root, account, 'projects', '-work-shop');
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, 'a.jsonl'), reply(id, now));
    }
    const reader = new ClaudeUsageReader({
      claudeDirs: async () => [join(root, '.claude-code'), join(root, '.claude-github')],
    });
    assert.equal((await reader.poll()).tokens, 120);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a transcript whose session was removed in Logline leaves the count, and comes back once it isn't", async () => {
  const root = mkdtempSync(join(tmpdir(), 'logline-claude-removed-'));
  try {
    const now = Date.now();
    let clock = now;
    const shop = join(root, 'projects', '-work-shop');
    mkdirSync(shop, { recursive: true });
    const kept = join(shop, 'a.jsonl');
    const gone = join(shop, 'b.jsonl');
    writeFileSync(kept, reply('msg_1', now));
    writeFileSync(gone, reply('msg_2', now));
    let removed = new Set<string>();
    const reader = new ClaudeUsageReader({ claudeDirs: async () => [root], removed: () => removed, now: () => clock });
    assert.equal((await reader.poll()).tokens, 120);
    removed = new Set([gone]);
    assert.equal((await reader.poll()).tokens, 60, 'it leaves at once, not at the next scan');
    clock += CODEX_SCAN_MS;
    assert.equal((await reader.poll()).tokens, 60, 'and a scan does not find it again');
    removed = new Set();
    clock += CODEX_SCAN_MS;
    assert.equal((await reader.poll()).tokens, 120, 'restored, it is read again from its start');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a session's subagents count, and leave with it", async () => {
  const root = mkdtempSync(join(tmpdir(), 'logline-claude-subagents-'));
  try {
    const now = Date.now();
    const shop = join(root, 'projects', '-work-shop');
    const nested = join(shop, 'a', 'subagents', 'review');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(shop, 'a.jsonl'), reply('msg_1', now));
    writeFileSync(join(shop, 'a', 'subagents', 'agent-1.jsonl'), reply('msg_2', now));
    writeFileSync(join(shop, 'a', 'subagents', 'agent-1.meta.json'), '{}');
    writeFileSync(join(nested, 'agent-2.jsonl'), reply('msg_3', now));
    let removed = new Set<string>();
    const reader = new ClaudeUsageReader({ claudeDirs: async () => [root], removed: () => removed });
    assert.equal((await reader.poll()).tokens, 180);
    removed = new Set([join(shop, 'a.jsonl')]);
    assert.equal((await reader.poll()).tokens, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the replies a branched session was copied with are counted in the session they came from', async () => {
  const root = mkdtempSync(join(tmpdir(), 'logline-claude-branch-'));
  try {
    const now = Date.now();
    const shop = join(root, 'projects', '-work-shop');
    mkdirSync(shop, { recursive: true });
    const yesterday = now - 86_400_000;
    const copied = { ...JSON.parse(reply('msg_1', yesterday)), forkedFrom: { sessionId: 'a', messageUuid: 'u' } };
    writeFileSync(join(shop, 'a.jsonl'), reply('msg_1', yesterday));
    writeFileSync(join(shop, 'b.jsonl'), JSON.stringify(copied) + '\n' + reply('msg_2', now));
    const reader = new ClaudeUsageReader({
      claudeDirs: async () => [root],
      window: () => ({ history: '30days', monthStart: 1 }),
    });
    assert.equal((await reader.poll()).periods!.week!.tokens, 120);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
