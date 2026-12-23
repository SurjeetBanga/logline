import * as vscode from 'vscode';
import { emptyDraft, type FormDraft } from '../../core/connections/connection-form';
import { GITLAB_URL, type ConnectionConfig, type ConnectionType } from '../../core/connections/connections';
import { azureProject } from '../../core/connections/azure-devops';
import { splunkInCompose } from '../../core/connections/splunk';
import type { FoundStore } from '../../protocol/connection-messages';

interface GitApi {
  readonly repositories: readonly {
    readonly rootUri: vscode.Uri;
    readonly state: { readonly remotes?: readonly { readonly name: string; readonly fetchUrl?: string }[] };
  }[];
}

/** A store the open project uses, with what the project says about it filled in. */
export interface ProjectStore extends FoundStore {
  draft: FormDraft;
}

/** A git remote's host and path: `https://github.com/acme/shop.git` and `git@github.com:acme/shop.git` alike. */
export function remoteParts(url: string): { host: string; path: string } | undefined {
  const match =
    /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(url) ??
    /^(?:[^@/]+@)?([^/:]+):(?!\/)(.+)$/.exec(url);
  const path = match?.[2].replace(/\/+$/, '').replace(/\.git$/, '');
  return match && path ? { host: match[1].toLowerCase(), path } : undefined;
}

/** Where Compose looks for a project's containers, in its order. */
const COMPOSE = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
/** A Compose file is short; anything longer is not read. */
const MAX_COMPOSE = 256 * 1024;

/** The text of a folder's Compose file, with its name. */
async function composeFile(folder: vscode.Uri): Promise<{ name: string; text: string } | undefined> {
  for (const name of COMPOSE) {
    const uri = vscode.Uri.joinPath(folder, name);
    try {
      if ((await vscode.workspace.fs.stat(uri)).size > MAX_COMPOSE) return undefined;
      return { name, text: new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)) };
    } catch {
      // Not there: the next name is tried.
    }
  }
  return undefined;
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** The `origin` remote of each repository in the workspace, else its first, from the built-in git extension. */
async function repositories(): Promise<{ root: vscode.Uri; url: string; host: string; path: string }[]> {
  const extension = vscode.extensions?.getExtension<{ getAPI(version: 1): GitApi }>('vscode.git');
  if (!extension) return [];
  try {
    const api = (extension.isActive ? extension.exports : await extension.activate()).getAPI(1);
    return api.repositories.flatMap(({ rootUri, state }) => {
      const remotes = state.remotes ?? [];
      const url = (remotes.find((remote) => remote.name === 'origin') ?? remotes[0])?.fetchUrl;
      const parts = url ? remoteParts(url) : undefined;
      return url && parts ? [{ root: rootUri, url, ...parts }] : [];
    });
  } catch {
    return [];
  }
}

const found = (
  type: ConnectionType,
  root: vscode.Uri,
  file: string,
  where: string,
  fields: Partial<FormDraft>,
): ProjectStore => ({
  id: vscode.Uri.joinPath(root, file).toString(),
  type,
  file,
  where,
  draft: { ...emptyDraft(type), ...fields },
});

/** Whether a connection reads what was found; one found without saying where is taken for any of its type. */
function reads(connection: ConnectionConfig, { type, draft }: ProjectStore): boolean {
  if (connection.type !== type) return false;
  const same = (value: string) => value.toLowerCase() === draft.repository.toLowerCase();
  switch (connection.type) {
    case 'splunk':
      return !draft.url || new URL(connection.url).hostname === new URL(draft.url).hostname;
    case 'github-actions':
      return same(connection.repository);
    case 'gitlab-ci':
      return same(connection.project);
    case 'azure-pipelines':
      return !draft.repository || same(`${connection.organization}/${connection.project}`);
    default:
      return false;
  }
}

/**
 * The stores the open project uses that have no connection yet, from which files it has and where its
 * repository is, on this machine. Only a Compose file is read, for the Splunk its containers log to.
 */
export async function projectStores(connections: readonly ConnectionConfig[]): Promise<ProjectStore[]> {
  const stores: ProjectStore[] = [];
  for (const { root, url, host, path } of await repositories()) {
    const azure = azureProject(url);
    for (const file of ['azure-pipelines.yml', 'azure-pipelines.yaml'])
      if (await exists(vscode.Uri.joinPath(root, file))) {
        // Azure Pipelines can build a repository kept elsewhere, whose remote does not say in which project.
        const repository = azure ? `${azure.organization}/${azure.project}` : '';
        stores.push(found('azure-pipelines', root, file, repository || path, { repository }));
        break;
      }
    if (host === 'github.com' && (await exists(vscode.Uri.joinPath(root, '.github', 'workflows'))))
      stores.push(found('github-actions', root, '.github/workflows', path, { repository: path }));
    else if (host !== 'github.com' && !azure && (await exists(vscode.Uri.joinPath(root, '.gitlab-ci.yml'))))
      stores.push(
        found('gitlab-ci', root, '.gitlab-ci.yml', path, {
          repository: path,
          url: `https://${host}` === GITLAB_URL ? '' : `https://${host}`,
        }),
      );
  }
  for (const { uri, name } of vscode.workspace.workspaceFolders ?? []) {
    const compose = await composeFile(uri);
    const splunk = compose && splunkInCompose(compose.text);
    if (splunk) stores.push(found('splunk', uri, compose.name, name, splunk));
  }
  return stores.filter((store) => !connections.some((connection) => reads(connection, store)));
}
