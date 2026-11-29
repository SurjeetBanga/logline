import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';

// The layers in ARCHITECTURE.md and the layers each one may load at runtime. Type-only imports are free:
// they disappear from the compiled output. The extension host (vscode, extension.ts) may load any host layer.
const ALLOWED: Record<string, string[]> = {
  core: ['core'],
  capture: ['capture', 'core'],
  storage: ['storage', 'core'],
  transfer: ['transfer', 'core'],
  protocol: ['protocol', 'core'],
  // Bundled alone into out/mcp.js and run outside the editor.
  mcp: ['mcp', 'protocol'],
  // Bundled for the browser: only DOM-free core helpers cross over.
  webview: ['webview', 'core'],
  vscode: ['vscode', 'core', 'capture', 'storage', 'transfer', 'protocol'],
  'extension.ts': ['vscode', 'core', 'capture', 'storage', 'transfer', 'protocol'],
  // The `vscode:uninstall` script runs without VS Code, after Logline is removed.
  'uninstall.ts': ['core'],
};

const src = join(__dirname, '..', 'src');
const layerOf = (file: string) => relative(src, file).split(sep)[0];

function runtimeImports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const specifiers: string[] = [];
  for (const match of text.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) {
    if (!match[1]) specifiers.push(match[2]);
  }
  return specifiers;
}

const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts'))
  .map((name) => join(src, name))
  .filter((file) => layerOf(file) !== 'test');

test('every source file belongs to a layer in ARCHITECTURE.md', () => {
  const unknown = sources.filter((file) => !(layerOf(file) in ALLOWED)).map((file) => relative(src, file));
  assert.deepEqual(unknown, [], 'add the new layer to ALLOWED and to ARCHITECTURE.md');
});

test('layers load only the layers below them, and only the editor host loads vscode', () => {
  const violations: string[] = [];
  for (const file of sources) {
    const layer = layerOf(file);
    for (const specifier of runtimeImports(file)) {
      const name = relative(src, file);
      if (specifier === 'vscode') {
        if (layer !== 'vscode' && layer !== 'extension.ts') violations.push(`${name} loads vscode`);
      } else if (specifier.startsWith('.')) {
        const target = layerOf(resolve(dirname(file), specifier));
        if (!ALLOWED[layer]?.includes(target)) violations.push(`${name} loads ${target} (${specifier})`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

// A source file over this many lines is due to be split into modules that each do one thing. The files already
// over it may grow only to the ceiling given here, their size when the limit was set rounded up to the next
// hundred; split one, then lower or remove its entry.
const MAX_LINES = 800;
const LARGE_FILES: Record<string, number> = {
  'vscode/agent/agent-access.ts': 1100,
  'vscode/connections/connections.ts': 1100,
  // The guide's text, one entry per topic.
  'vscode/onboarding/guide-content.ts': 1100,
  'vscode/usage.ts': 1000,
  'core/code/log-sites.ts': 1000,
  'vscode/editor/log-doctor.ts': 900,
};

test('source files stay small enough to read as one piece', () => {
  const oversized: string[] = [];
  for (const file of sources) {
    const name = relative(src, file).split(sep).join('/');
    const lines = readFileSync(file, 'utf8').split('\n').length;
    const limit = LARGE_FILES[name] ?? MAX_LINES;
    if (lines > limit) oversized.push(`${name} has ${lines} lines, over ${limit}: split it into modules`);
  }
  assert.deepEqual(oversized, []);
  const unknown = Object.keys(LARGE_FILES).filter(
    (name) => !sources.some((file) => relative(src, file).split(sep).join('/') === name),
  );
  assert.deepEqual(unknown, [], 'remove entries for files that were moved or deleted');
});
