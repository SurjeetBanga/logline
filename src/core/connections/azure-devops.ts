// Which Azure DevOps project an Azure Pipelines connection reads, from the ways
// it is written: a page of the web app, a git remote, or organization/project.

export const AZURE_DEVOPS_URL = 'https://dev.azure.com';

export interface AzureProject {
  organization: string;
  project: string;
}

/** An organization's name, as it stands in its address. */
export function isAzureOrganization(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,48}[A-Za-z0-9])?$/.test(value);
}

/** A project's name, which may have spaces, as Azure DevOps allows them. */
export function isAzureProject(value: string): boolean {
  return (
    /^[^\\/:*?"'<>;#$&{},+=[\]|%]{1,64}$/.test(value) && !/^[_.]|\.$|^\s|\s$/.test(value) && !/\p{Cc}/u.test(value)
  );
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The project text names, if it names one: `acme/Shop`, a page of it, or the remote of one of its repositories. */
export function azureProject(typed: string): AzureProject | undefined {
  const text = typed.trim();
  const ssh =
    /^(?:ssh:\/\/)?(?:[^@/]+@)?(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)(?::\d+)?[:/]v3\/(.+)$/i.exec(text);
  let parts: string[];
  if (ssh) parts = ssh[1].split('/');
  else if (/^(?:https?:\/\/)?(?:[^@/]+@)?(?:dev\.azure\.com|[a-z0-9-]+\.visualstudio\.com)(?:\/|$)/i.test(text)) {
    const [, host, path] = /^(?:https?:\/\/)?(?:[^@/]+@)?([^/]+)\/?([^?#]*)/i.exec(text)!;
    const old = /^([a-z0-9-]+)\.visualstudio\.com$/i.exec(host);
    parts = path.split('/').filter(Boolean);
    // An address from before dev.azure.com names the organization in its host, and may name its collection.
    if (old) parts = [old[1], ...(/^DefaultCollection$/i.test(parts[0] ?? '') ? parts.slice(1) : parts)];
    // The repository that has its project's name is written without the project.
    if (parts[1] === '_git') parts.splice(1, 1);
  } else {
    parts = text.split('/');
    if (parts.length !== 2) return undefined;
  }
  const [organization, project] = parts.map((part) => decoded(part).trim());
  return organization && project && isAzureOrganization(organization) && isAzureProject(project)
    ? { organization, project }
    : undefined;
}
