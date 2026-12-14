import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeConfigDirs, namedClaudeDirs } from './claude-dirs';

test('Claude Code folders are named by Logline, the environment, and the Claude Code extension', () => {
  assert.deepEqual(
    namedClaudeDirs({
      env: { CLAUDE_CONFIG_DIR: '~/.claude-code' },
      extensionEnv: [
        { name: 'ANTHROPIC_MODEL', value: 'opus' },
        { name: 'CLAUDE_CONFIG_DIR', value: ' /work/claude ' },
        { name: 'CLAUDE_CONFIG_DIR' },
        null,
      ],
      named: ['~/.claude-github', 3, ''],
    }),
    ['~/.claude-github', '~/.claude-code', '/work/claude'],
  );
  assert.deepEqual(namedClaudeDirs({ env: {}, extensionEnv: 'nope', named: 'nope' }), []);
});

test("every folder with Claude Code's projects is found once: named, ~/.claude, and ~/.claude-<account>", async () => {
  const root = mkdtempSync(join(tmpdir(), 'logline-claude-dirs-'));
  try {
    const home = join(root, 'home');
    const claude = (dir: string) => mkdirSync(join(dir, 'projects'), { recursive: true });
    claude(join(home, '.claude'));
    claude(join(home, '.claude-code'));
    claude(join(home, '.claude-github'));
    claude(join(root, 'elsewhere'));
    // No projects folder: Claude Code never ran with it.
    mkdirSync(join(home, '.claude-empty'));
    writeFileSync(join(home, '.claude.json'), '{}');
    // A link to a folder already found is not read twice.
    symlinkSync(join(home, '.claude-code'), join(home, '.claude-alias'), 'dir');

    assert.deepEqual(await claudeConfigDirs(['~/.claude-github', join(root, 'elsewhere'), '~/missing'], home), [
      join(home, '.claude-github'),
      join(root, 'elsewhere'),
      join(home, '.claude'),
      join(home, '.claude-alias'),
    ]);
    assert.deepEqual(await claudeConfigDirs([], join(root, 'nobody')), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
