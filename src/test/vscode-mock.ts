import type { VscodeFake } from './vscode-fake';

/**
 * Load VS Code adapters with editor I/O replaced. Pure modules never need this. The stand-in is
 * checked against the real API: build it with `fakeVscode()` from `./vscode-fake`.
 */
export function withVscode<T>(mock: VscodeFake, load: () => T): T {
  const loader = require('node:module') as { _load: (name: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  loader._load = (name, ...args) => (name === 'vscode' ? mock : original(name, ...args));
  try {
    return load();
  } finally {
    loader._load = original;
  }
}
