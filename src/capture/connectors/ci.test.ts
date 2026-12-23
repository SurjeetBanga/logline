import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AzurePipelinesConnector } from './azure-pipelines';
import type { CiConnector } from './ci';
import { GitHubActionsConnector } from './github-actions';

const range = { fromMs: 0, toMs: 1, limit: 10, query: '' };

/** Each system whose sign-in is the editor's, reading a project without runs. */
const SYSTEMS: Record<string, (token: (interactive: boolean) => string | undefined) => CiConnector> = {
  'GitHub Actions': (token) =>
    new GitHubActionsConnector(
      { id: 'ci', label: 'ci', type: 'github-actions', repository: 'o/r' },
      { token: async (interactive) => token(interactive), branch: async () => 'main' },
      () => 5000,
      async () => Response.json({ workflow_runs: [] }),
    ),
  'Azure Pipelines': (token) =>
    new AzurePipelinesConnector(
      { id: 'ci', label: 'ci', type: 'azure-pipelines', organization: 'o', project: 'p' },
      { token: async ({ interactive }) => token(interactive), branch: async () => 'main' },
      () => 5000,
      async () => Response.json({ value: [] }),
    ),
};

for (const [name, make] of Object.entries(SYSTEMS)) {
  test(`${name}: a search may ask to sign in, and a tail reading on or the panel's list of jobs may not`, async () => {
    const asked: boolean[] = [];
    let signedIn = true;
    const connector = make((interactive) => {
      asked.push(interactive);
      return signedIn ? 'session' : undefined;
    });
    await connector.fetchLogs({ ...range, order: 'desc' });
    assert.equal(asked[0], true);
    assert.ok(asked.length > 1 && !asked.slice(1).includes(true), 'asked once, not at each request');

    asked.length = 0;
    await connector.fetchLogs({ ...range, order: 'asc' });
    await connector.services(0, 1);
    assert.ok(asked.length && !asked.includes(true));

    signedIn = false;
    await assert.rejects(connector.fetchLogs({ ...range, order: 'asc' }), /Run a search on this connection to sign in/);
    await assert.rejects(
      connector.fetchLogs({ ...range, order: 'desc' }),
      /^Error: Sign in to (GitHub|Microsoft) in VS Code/,
    );
  });
}
