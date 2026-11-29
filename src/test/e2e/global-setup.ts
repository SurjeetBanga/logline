import { join } from 'node:path';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

/**
 * Finds VS Code in .vscode-test, or downloads it there, once before any test starts, and hands its path to the
 * tests: the latest stable, or the version VSCODE_VERSION names.
 */
export default async function globalSetup(): Promise<void> {
  process.env.LOGLINE_E2E_VSCODE = await downloadAndUnzipVSCode({
    version: process.env.VSCODE_VERSION ?? 'stable',
    cachePath: join(__dirname, '..', '..', '..', '.vscode-test'),
  });
}
