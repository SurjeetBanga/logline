import * as vscode from 'vscode';
import type { AzureAuth } from '../../capture/connectors/azure';
import type { AzureDevOpsAuth } from '../../capture/connectors/azure-pipelines';
import { AZURE_CLOUDS } from '../../core/connections/azure';
import { checkedOutBranch } from './github-auth';

/**
 * Azure Monitor connections sign in with the Microsoft account VS Code knows, through VS Code's own client, so
 * no app is registered and no token is typed or stored by Logline. VS Code keeps the session and renews its
 * token, and asks once, when a connection is tested or searched.
 */
export const azureAuth: AzureAuth = {
  async token({ cloud, tenant, interactive }) {
    const { label, scope, environment } = AZURE_CLOUDS[cloud];
    // VS Code signs in to one other cloud, the one its setting names; for any other it would ask the wrong one.
    if (
      environment &&
      vscode.workspace.getConfiguration('microsoft-sovereign-cloud').get<string>('environment') !== environment
    )
      throw new Error(
        `To sign in to ${label}, set microsoft-sovereign-cloud.environment to ${environment} in VS Code’s settings, then try again.`,
      );
    let session: vscode.AuthenticationSession | undefined;
    try {
      session = await vscode.authentication.getSession(
        environment ? 'microsoft-sovereign-cloud' : 'microsoft',
        // The second is how VS Code is told which directory to sign in to; it is not sent as a scope.
        [scope, ...(tenant ? [`VSCODE_TENANT:${tenant}`] : [])],
        interactive ? { createIfNone: true } : { silent: true },
      );
    } catch (error) {
      // Only Microsoft's error number is repeated: the rest of its message can name accounts and directories.
      const code = /\bAADSTS\d+\b/.exec(String(error))?.[0];
      throw new Error(
        code
          ? `Microsoft refused the sign-in (${code}). Your organization may have to allow Visual Studio Code to read Log Analytics, or the connection may need the workspace’s Directory ID.`
          : 'VS Code did not sign in to Microsoft. Search again, and allow the sign-in when VS Code asks.',
      );
    }
    if (!session)
      throw new Error('VS Code is not signed in to Microsoft. Run a search on this connection to sign in again.');
    return session.accessToken;
  },
};

/** Azure DevOps, by the id Microsoft gives every one of its services. */
const AZURE_DEVOPS_SCOPE = '499b84ac-1321-427f-aa17-267ca6975798/.default';

/** Azure Pipelines connections sign in the same way, with a token for Azure DevOps. */
export const azureDevOpsAuth: AzureDevOpsAuth = {
  async token({ tenant, interactive }) {
    try {
      const scopes = [AZURE_DEVOPS_SCOPE, ...(tenant ? [`VSCODE_TENANT:${tenant}`] : [])];
      // Asks to sign in only when VS Code has no Microsoft session with this scope yet.
      const options = interactive ? { createIfNone: true } : { silent: true };
      return (await vscode.authentication.getSession('microsoft', scopes, options))?.accessToken;
    } catch {
      return undefined;
    }
  },
  branch: checkedOutBranch,
};
