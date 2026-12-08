import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DISK_BATCH_MS, DiskChanges, generatedPath, gitIgnored, packageRoot, workspaceFile } from './workspace-changes';

test('what tools write is generated; code is not, even in a folder named like a build folder', () => {
  for (const path of [
    'node_modules/x/index.js',
    'packages/a/node_modules/x/index.js',
    '.git/index',
    '.claude/settings.local.json',
    'src/.cache/x.js',
    '.DS_Store',
    'dist/app.js',
    'coverage/lcov.info',
    'logs/today.txt',
    'app.log',
    'db.sqlite3',
    'data/app.db-wal',
    'server.pid',
    'Cargo.lock',
    'src/a.ts~',
  ])
    assert.equal(generatedPath(path), true, path);
  for (const path of ['src/logs/logger.ts', 'scripts/build/index.ts', 'src/out/x.ts', 'math.js', '.env', 'src/a.ts'])
    assert.equal(generatedPath(path), false, path);
});

test("a build folder at the top of a package is generated, as it is at the workspace's", () => {
  const packages = new Set(['packages/app']);
  const isPackage = (folder: string) => packages.has(folder);
  assert.equal(generatedPath('packages/app/dist/index.js', isPackage), true);
  assert.equal(generatedPath('packages/app/src/build/index.ts', isPackage), false);
  assert.equal(generatedPath('packages/dist/index.js', isPackage), false, 'packages itself is no package');
});

test('a package is told by its manifest', (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), 'logline-changes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'packages', 'app'), { recursive: true });
  writeFileSync(join(root, 'packages', 'app', 'package.json'), '{}');
  const isPackage = packageRoot(root);
  assert.equal(isPackage('packages/app'), true);
  assert.equal(isPackage('packages'), false);
});

test('a file is placed in the workspace folder it is in, or in none', () => {
  assert.deepEqual(workspaceFile('/w/src/a.ts', ['/v', '/w']), { root: '/w', path: 'src/a.ts' });
  assert.equal(workspaceFile('/elsewhere/a.ts', ['/w']), undefined);
  assert.equal(workspaceFile('/w', ['/w']), undefined, 'the folder itself is no file in it');
  assert.equal(workspaceFile('/w/a.ts', []), undefined);
});

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('git says which files it ignores, and none outside a repository', { skip: !hasGit() }, async (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), 'logline-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(await gitIgnored(root, ['vendor/a.php']), new Set(), 'not a repository');
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, '.gitignore'), 'vendor/\n*.sqlite3\n');
  assert.deepEqual(
    await gitIgnored(root, ['vendor/a.php', 'src/a.ts', 'db.sqlite3', 'src/b c.ts']),
    new Set(['vendor/a.php', 'db.sqlite3']),
  );
  assert.deepEqual(await gitIgnored(root, ['src/a.ts']), new Set(), 'none ignored');
});

test('writes are handed over together once the batch time passes, and at most so many of them', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const batches: string[][] = [];
  const disk = new DiskChanges((paths) => {
    batches.push(paths);
  });
  for (let i = 0; i < 6000; i++) disk.add(`/w/vendor/${i}.php`);
  disk.add('/w/vendor/0.php');
  assert.equal(batches.length, 0);
  t.mock.timers.tick(DISK_BATCH_MS);
  await disk.flush();
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 5000);
  await disk.flush();
  assert.equal(batches.length, 1, 'nothing more to hand over');
  disk.add('/w/a.ts');
  disk.dispose();
  await disk.flush();
  assert.equal(batches.length, 1, 'a disposed batch is dropped');
});
