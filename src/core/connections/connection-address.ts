// An address pasted where the Connections tab asks for a store: which store it
// is, and what of the form it fills in.

import { applyUrl, emptyDraft, type FormDraft } from './connection-form';
import { DATADOG_SITES, GITLAB_URL, type ConnectionType } from './connections';
import { azureProject } from './azure-devops';
import { splunkAddress } from './splunk';

const SCHEMES: [RegExp, ConnectionType][] = [
  [/^postgres(?:ql)?:\/\//i, 'postgres'],
  [/^mysql:\/\//i, 'mysql'],
  [/^mongodb(?:\+srv)?:\/\//i, 'mongodb'],
];

/** The form filled in from an address, or undefined when the text is not one Logline knows. */
export function draftFromAddress(value: string): FormDraft | undefined {
  const text = value.trim();
  const type = SCHEMES.find(([scheme]) => scheme.test(text))?.[1];
  // An address still missing its database is already known by its scheme.
  if (type) return applyUrl(emptyDraft(type), text) ?? emptyDraft(type);
  if (/\.(?:db|sqlite3?|db3)$/i.test(text)) return { ...emptyDraft('sqlite'), path: text };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  const { host, origin } = url;
  const [owner, name] = url.pathname.split('/').filter(Boolean);
  if (host === 'github.com' && owner && name)
    return { ...emptyDraft('github-actions'), repository: `${owner}/${name.replace(/\.git$/, '')}` };
  const pipelines = /(?:^|\.)dev\.azure\.com$|\.visualstudio\.com$/.test(host) && azureProject(text);
  if (pipelines)
    return { ...emptyDraft('azure-pipelines'), repository: `${pipelines.organization}/${pipelines.project}` };
  if (host.startsWith('gitlab.') && owner && name)
    return {
      ...emptyDraft('gitlab-ci'),
      repository: url.pathname.replace(/^\/|\/-\/.*$|\/$|\.git$/g, ''),
      url: origin === GITLAB_URL ? '' : origin,
    };
  // The web app's address, such as app.datadoghq.eu, names its site; the longest, as sites end alike.
  const site = [...DATADOG_SITES]
    .sort((a, b) => b.length - a.length)
    .find((one) => host === one || host.endsWith(`.${one}`));
  if (site) return { ...emptyDraft('datadog'), site };
  if (/(?:^|\.)console\.aws\.amazon\.com$/.test(host)) {
    const region = url.searchParams.get('region') ?? /^([a-z]{2}(?:-[a-z]+)+-\d)\./.exec(host)?.[1] ?? '';
    return { ...emptyDraft('cloudwatch'), region };
  }
  if (host === 'console.cloud.google.com')
    return { ...emptyDraft('gcp'), project: url.searchParams.get('project') ?? '' };
  if (url.port === '8089' || host.endsWith('.splunkcloud.com'))
    return { ...emptyDraft('splunk'), url: splunkAddress(`${origin}${url.pathname}`) };
  if (url.port === '3100' || /^logs-prod-.*\.grafana\.net$/.test(host)) return { ...emptyDraft('loki'), url: origin };
  if (url.port === '9200' || /\.es\.(?:amazonaws|io)|\.elastic-cloud\.com$|\.es\.amazonaws\.com$/.test(host))
    return { ...emptyDraft('elasticsearch'), url: origin };
  return undefined;
}
