import { suggestsIam } from '../../core/connections/connection-form';
import { MAX_LOG_GROUPS } from '../../core/connections/connections';
import { h, type Child } from './dom';
import type { FormContext } from './context';
/** How to sign in to a log service or CI system: each one's fields. */
export function createServices(ctx: FormContext) {
  const { s, act } = ctx;

  function cloudwatchDetails(): Child[] {
    return [
      h(
        'div',
        { className: 'grid' },
        act.profileField(
          'AWS profile',
          'Its keys, credential_process, or SSO session from aws sso login. Nothing is stored.',
          (profile) => {
            // A profile's region is where its logs usually are; one typed by hand stays.
            if (profile?.region && !s.draft.region.trim()) {
              s.draft.region = profile.region;
              act.renderDetails();
            }
          },
        ),
        act.field('region', 'Region', { placeholder: 'us-east-1' }),
        act.field('logGroups', 'Log groups', {
          rows: 3,
          wide: true,
          placeholder: '/aws/lambda/checkout',
          hint: `Names or ARNs, one a line, up to ${MAX_LOG_GROUPS}. Searches use FilterLogEvents rather than Logs Insights, and need logs:FilterLogEvents and logs:DescribeLogGroups.`,
        }),
      ),
    ];
  }

  function gcpDetails(): Child[] {
    return [
      h(
        'div',
        { className: 'grid' },
        act.field('project', 'Project', {
          placeholder: 'shop-prod-1234',
          hint: 'The Google Cloud project id, as gcloud config get-value project prints it.',
        }),
        act.field('filter', 'Narrow every search to', {
          wide: true,
          placeholder: 'resource.type="cloud_run_revision"',
          hint: 'Optional: a query in the Logging query language that every search adds.',
        }),
      ),
      h(
        'div',
        { className: 'hint' },
        'Signs in with Application Default Credentials: run gcloud auth application-default login, or set GOOGLE_APPLICATION_CREDENTIALS to a service account key. Reading logs needs the Logs Viewer role. Nothing is stored.',
      ),
    ];
  }

  function githubDetails(): Child[] {
    return [
      h(
        'div',
        { className: 'grid' },
        act.field('repository', 'Repository', {
          placeholder: 'octo-org/shop',
          hint: 'The repository as owner/name, or its github.com address.',
        }),
        act.field('branch', 'Branch', {
          placeholder: 'The checked-out branch',
          hint: 'Optional: the branch whose runs are read. Left empty, it follows the branch checked out in this workspace.',
        }),
      ),
      h(
        'div',
        { className: 'hint' },
        'Signs in with the GitHub account VS Code is signed in to; VS Code asks the first time. A search reads the jobs that failed in the newest failed runs of the branch in its range. Nothing is stored.',
      ),
    ];
  }

  function gitlabDetails(): Child[] {
    return [
      h(
        'div',
        { className: 'grid' },
        act.field('repository', 'Project', {
          placeholder: 'my-group/shop',
          hint: 'The project as group/name, with any subgroups, or its address.',
        }),
        act.field('branch', 'Branch', {
          placeholder: 'The checked-out branch',
          hint: 'Optional: the branch whose pipelines are read. Left empty, it follows the branch checked out in this workspace.',
        }),
        act.field('url', 'GitLab URL', {
          placeholder: 'https://gitlab.com',
          hint: 'Optional: your own GitLab, such as https://gitlab.example.com. Left empty, gitlab.com.',
        }),
        act.secretField(
          'password',
          'Access token',
          'A personal, group, or project access token with the read_api scope. Leave empty for a public project. Kept in VS Code secret storage, never in settings.',
        ),
      ),
      h(
        'div',
        { className: 'hint' },
        'A search reads the jobs that failed in the newest failed pipelines of the branch in its range, leaving out jobs allowed to fail.',
      ),
    ];
  }

  function elasticDetails(): Child[] {
    const iamHint = h(
      'div',
      { className: 'hint callout', hidden: !(suggestsIam(s.draft) && s.draft.auth === 'password') },
      'This is an Amazon OpenSearch endpoint: it can sign requests with AWS credentials instead.',
    );
    return [
      h(
        'div',
        { className: 'grid' },
        act.field('url', 'URL', {
          wide: true,
          placeholder: 'http://localhost:9200',
          hint: 'The cluster’s URL: Elasticsearch, Elastic Cloud, OpenSearch, or Amazon OpenSearch Service.',
          onInput: (value) => {
            s.draft.url = value;
            iamHint.hidden = !(suggestsIam(s.draft) && s.draft.auth === 'password');
          },
        }),
      ),
      iamHint,
      act.choice(
        'auth',
        'Sign in with',
        s.draft.auth,
        [
          { value: 'password', label: 'User or API key' },
          { value: 'iam', label: 'AWS credentials', hint: 'For Amazon OpenSearch Service' },
        ],
        (value) => {
          s.draft.auth = value;
          act.renderDetails();
          act.changed();
        },
      ),
      s.draft.auth === 'iam'
        ? act.profileField(
            'AWS profile that signs requests',
            'Its keys, credential_process, or SSO session from aws sso login. The region is read from the URL.',
          )
        : h(
            'div',
            { className: 'grid' },
            act.field('user', 'User', { hint: 'For basic auth. Leave empty to sign in with an API key.' }),
            act.secretField(
              'password',
              'Password or API key',
              'Without a user, the encoded API key from Kibana or the API. Kept in VS Code secret storage, never in settings.',
            ),
          ),
    ];
  }

  function lokiDetails(): Child[] {
    return [
      h(
        'div',
        { className: 'grid' },
        act.field('url', 'URL', {
          wide: true,
          placeholder: 'http://localhost:3100',
          hint: 'The Loki API, such as https://logs-prod-012.grafana.net for Grafana Cloud.',
        }),
        act.field('user', 'User', {
          hint: 'For basic auth, such as a Grafana Cloud user id. Leave empty for a bearer token.',
        }),
        act.secretField(
          'password',
          'Password or token',
          'Leave empty if Loki needs none. Kept in VS Code secret storage, never in settings.',
        ),
        act.field('tenant', 'Tenant', { hint: 'For a multi-tenant Loki: sent as X-Scope-OrgID.' }),
        act.field('selector', 'Streams', {
          placeholder: '{service_name=~".+"}',
          hint: 'The stream selector a search reads when it names no service.',
        }),
      ),
    ];
  }

  function datadogDetails(): Child[] {
    const other = !s.sites.includes(s.draft.site);
    const siteSelect = h(
      'select',
      {
        id: 'field-site-choice',
        onchange: () => {
          s.draft.site = siteSelect.value === 'other' ? '' : siteSelect.value;
          act.renderDetails();
          act.changed();
        },
      },
      ...s.sites.map((site) =>
        h(
          'option',
          { value: site, ...(site === s.draft.site ? { selected: true } : {}) },
          site === 'datadoghq.com' ? `${site} (US1)` : site,
        ),
      ),
      h('option', { value: 'other', ...(other ? { selected: true } : {}) }, 'Other: an API URL, such as a proxy'),
    );
    return [
      h(
        'div',
        { className: 'grid' },
        h(
          'div',
          { className: 'field' },
          h('label', { for: 'field-site-choice' }, 'Site'),
          siteSelect,
          h('div', { className: 'hint' }, 'The domain of your Datadog web app.'),
        ),
        other ? act.field('site', 'API URL', { placeholder: 'https://datadog-proxy.example.com' }) : undefined,
      ),
      act.choice(
        'keyKind',
        'Sign in with',
        s.draft.keyKind,
        [
          { value: 'keys', label: 'API and application keys' },
          { value: 'token', label: 'Access token' },
        ],
        (value) => {
          s.draft.keyKind = value;
          act.renderDetails();
          act.changed();
        },
      ),
      s.draft.keyKind === 'token'
        ? h('div', { className: 'grid' }, act.secretField('token', 'Access token'))
        : h(
            'div',
            { className: 'grid' },
            act.secretField('apiKey', 'API key', 'Organization Settings › API Keys.'),
            act.secretField('appKey', 'Application key', 'Organization Settings › Application Keys.'),
          ),
      h(
        'div',
        { className: 'hint' },
        'They need the logs_read_data permission, and are kept in VS Code secret storage, never in settings.',
      ),
    ];
  }

  return { cloudwatchDetails, gcpDetails, githubDetails, gitlabDetails, elasticDetails, lokiDetails, datadogDetails };
}
