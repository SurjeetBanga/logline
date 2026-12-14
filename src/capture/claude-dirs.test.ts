import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
    // Copies kept aside are not accounts.
    claude(join(home, '.claude.bak'));
    claude(join(home, '.claude-backup-2'));
    // A link to a folder already found is not read twice, nor is a folder whose projects link to another's.
    symlinkSync(join(home, '.claude-code'), join(home, '.claude-alias'), 'dir');
    mkdirSync(join(home, '.claude-shared'));
    symlinkSync(join(home, '.claude', 'projects'), join(home, '.claude-shared', 'projects'), 'dir');

    const real = (dir: string) => realpathSync.native(dir);
    assert.deepEqual(await claudeConfigDirs(['~/.claude-github', join(root, 'elsewhere'), '~/missing'], home), [
      real(join(home, '.claude-github')),
      real(join(root, 'elsewhere')),
      real(join(home, '.claude')),
      // Named with its link resolved, whichever name was found first.
      real(join(home, '.claude-code')),
    ]);
    assert.deepEqual(await claudeConfigDirs([], join(root, 'nobody')), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
