import { AZURE_CLOUDS, AZURE_TABLES, MAX_AZURE_TABLES, type AzureCloud } from '../../core/connections/azure';
import { suggestsIam } from '../../core/connections/connection-form';
import { MAX_LOG_GROUPS } from '../../core/connections/connections';
import { MAX_SPLUNK_INDEXES } from '../../core/connections/splunk';
import { h, type Child } from './dom';
import type { FormContext } from './context';
/** How to sign in to a log service or CI system: each one's fields. */
export function createServices(ctx: FormContext) {
  const { s, act: shared } = ctx;
  const { field, more, secretField, profileField, choice, changed, renderDetails } = shared;

  function cloudwatchDetails(): Child[] {
    return [
      h(
        'div',
        'grid',
        profileField('AWS profile', 'Its keys, credential_process, or SSO session from aws sso login.', (profile) => {
          // A profile's region is where its logs usually are; one typed by hand stays.
          if (profile?.region && !s.draft.region.trim()) {
            s.draft.region = profile.region;
            renderDetails();
          }
        }),
        field('region', 'Region', { placeholder: 'us-east-1' }),
        field('logGroups', 'Log groups', {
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
        'grid',
        field('project', 'Project', {
          placeholder: 'shop-prod-1234',
          hint: 'The Google Cloud project id, as gcloud config get-value project prints it.',
        }),
      ),
      more(
        ['filter'],
        field('filter', 'Narrow every search to', {
          wide: true,
          placeholder: 'resource.type="cloud_run_revision"',
          hint: 'A query in the Logging query language that every search adds.',
        }),
      ),
      h(
        'div',
        'hint',
        'Signs in with Application Default Credentials: run gcloud auth application-default login, or set GOOGLE_APPLICATION_CREDENTIALS to a service account key. Reading logs needs the Logs Viewer role.',
      ),
    ];
  }

  function azureDetails(): Child[] {
    const cloud = s.draft.cloud as AzureCloud;
    const { environment } = AZURE_CLOUDS[cloud];
    return [
      field('workspace', 'Workspace ID', {
        placeholder: '12345678-90ab-cdef-1234-567890abcdef',
        hint: 'On the Overview page of the Log Analytics workspace. An Application Insights resource names its workspace on its own.',
      }),
      more(
        cloud === 'public' ? ['tenant', 'tables'] : ['cloud'],
        choice(
          'cloud',
          'Cloud',
          cloud,
          [
            { value: 'public', label: 'Azure' },
            { value: 'usgov', label: 'US Government' },
            { value: 'china', label: 'China' },
          ],
          (value) => {
            s.draft.cloud = value;
            renderDetails();
            changed();
          },
        ),
        field('tenant', 'Directory ID', {
          placeholder: 'Your own directory',
          hint: 'The directory (tenant) of the workspace, when your account is a guest in it.',
        }),
        field('tables', 'Tables', {
          rows: 4,
          wide: true,
          placeholder: AZURE_TABLES.join('\n'),
          hint: `Table names, one a line, up to ${MAX_AZURE_TABLES}. Tables the workspace does not have are skipped.`,
        }),
      ),
      h(
        'div',
        'hint',
        `Uses the Microsoft account VS Code is signed in to; VS Code asks the first time.${environment ? ` Set microsoft-sovereign-cloud.environment to ${environment} in VS Code’s settings first.` : ''} Reading logs needs the Log Analytics Reader role.`,
      ),
    ];
  }

  function githubDetails(): Child[] {
    return [
      h(
        'div',
        'grid',
        field('repository', 'Repository', {
          placeholder: 'octo-org/shop',
          hint: 'As owner/name, or its github.com address.',
        }),
      ),
      more(
        ['branch'],
        field('branch', 'Branch', {
          placeholder: 'The checked-out branch',
          hint: 'The branch whose runs are read. Left empty, it follows the branch checked out in this workspace.',
        }),
      ),
      h(
        'div',
        'hint',
        'Uses the GitHub account VS Code is signed in to; VS Code asks the first time. Reads the jobs that failed in the newest failed runs of the branch.',
      ),
    ];
  }

  function gitlabDetails(): Child[] {
    return [
      h(
        'div',
        'grid',
        field('repository', 'Project', {
          placeholder: 'my-group/shop',
          hint: 'As group/name, with any subgroups, or its address.',
        }),
        secretField(
          'password',
          'Access token',
          'A personal, group, or project access token with the read_api scope. Leave empty for a public project.',
        ),
      ),
      more(
        ['branch', 'url'],
        field('branch', 'Branch', {
          placeholder: 'The checked-out branch',
          hint: 'The branch whose pipelines are read. Left empty, it follows the branch checked out in this workspace.',
        }),
        field('url', 'GitLab address', {
          placeholder: 'https://gitlab.com',
          hint: 'Your own GitLab, such as https://gitlab.example.com.',
        }),
      ),
      h(
        'div',
        'hint',
        'Reads the jobs that failed in the newest failed pipelines of the branch, leaving out jobs allowed to fail.',
      ),
    ];
  }

  function azurePipelinesDetails(): Child[] {
    return [
      h(
        'div',
        'grid',
        field('repository', 'Project', {
          placeholder: 'acme/Shop',
          hint: 'As organization/project, or the address of any page of it.',
        }),
      ),
      more(
        ['branch', 'tenant'],
        field('branch', 'Branch', {
          placeholder: 'The checked-out branch',
          hint: 'The branch whose runs are read. Left empty, it follows the branch checked out in this workspace.',
        }),
        field('tenant', 'Directory ID', {
          placeholder: 'Your own directory',
          hint: 'The directory (tenant) of the organization, when your account is a guest in it.',
        }),
      ),
      h(
        'div',
        'hint',
        'Uses the Microsoft account VS Code is signed in to; VS Code asks the first time. Reads the jobs that failed in the newest failed runs of the branch.',
      ),
    ];
  }

  function elasticDetails(): Child[] {
    const iamHint = h(
      'div',
      { class: 'hint callout', hidden: !(suggestsIam(s.draft) && s.draft.auth === 'password') },
      'This is an Amazon OpenSearch endpoint: it can sign requests with AWS credentials instead.',
    );
    return [
      h(
        'div',
        'grid',
        field('url', 'Address', {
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
      choice(
        'auth',
        'Sign in with',
        s.draft.auth,
        [
          { value: 'password', label: 'User or API key' },
          { value: 'iam', label: 'AWS credentials', hint: 'For Amazon OpenSearch Service' },
        ],
        (value) => {
          s.draft.auth = value;
          renderDetails();
          changed();
        },
      ),
      s.draft.auth === 'iam'
        ? profileField(
            'AWS profile that signs requests',
            'Its keys, credential_process, or SSO session from aws sso login. The region is read from the URL.',
          )
        : h(
            'div',
            'grid',
            field('user', 'User', { hint: 'For basic auth. Leave empty to sign in with an API key.' }),
            secretField(
              'password',
              'Password or API key',
              'Without a user, the encoded API key from Kibana or the API.',
            ),
          ),
    ];
  }

  function splunkDetails(): Child[] {
    return [
      h(
        'div',
        'grid',
        field('url', 'Address', {
          wide: true,
          placeholder: 'acme.splunkcloud.com',
          hint: 'The API’s port, 8089, is added unless you type another.',
        }),
        field('user', 'User', { hint: 'Leave empty to sign in with a token.' }),
        secretField('password', 'Password or token', 'Tokens are made in Settings › Tokens.'),
      ),
      more(
        ['indexes'],
        field('indexes', 'Indexes', {
          rows: 3,
          wide: true,
          placeholder: 'web\npayments',
          hint: `Names, one a line, up to ${MAX_SPLUNK_INDEXES}. Left empty, every index your user may search.`,
        }),
      ),
    ];
  }

  function lokiDetails(): Child[] {
    return [
      h(
        'div',
        'grid',
        field('url', 'Address', {
          wide: true,
          placeholder: 'http://localhost:3100',
          hint: 'The Loki API, such as https://logs-prod-012.grafana.net for Grafana Cloud.',
        }),
        field('user', 'User', {
          hint: 'For basic auth, such as a Grafana Cloud user id. Leave empty for a bearer token.',
        }),
        secretField('password', 'Password or token', 'Leave empty if Loki needs none.'),
      ),
      more(
        ['tenant', 'selector'],
        field('tenant', 'Tenant', { hint: 'For a multi-tenant Loki: sent as X-Scope-OrgID.' }),
        field('selector', 'Streams', {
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
          renderDetails();
          changed();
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
        'grid',
        h(
          'div',
          'field',
          h('label', { for: 'field-site-choice' }, 'Site'),
          siteSelect,
          h('div', 'hint', 'The domain of your Datadog web app.'),
        ),
        other ? field('site', 'API URL', { placeholder: 'https://datadog-proxy.example.com' }) : undefined,
      ),
      choice(
        'keyKind',
        'Sign in with',
        s.draft.keyKind,
        [
          { value: 'keys', label: 'API and application keys' },
          { value: 'token', label: 'Access token' },
        ],
        (value) => {
          s.draft.keyKind = value;
          renderDetails();
          changed();
        },
      ),
      s.draft.keyKind === 'token'
        ? h('div', 'grid', secretField('token', 'Access token'))
        : h(
            'div',
            'grid',
            secretField('apiKey', 'API key', 'Organization Settings › API Keys.'),
            secretField('appKey', 'Application key', 'Organization Settings › Application Keys.'),
          ),
      h('div', 'hint', 'They need the logs_read_data permission.'),
    ];
  }

  return {
    cloudwatchDetails,
    gcpDetails,
    azureDetails,
    githubDetails,
    gitlabDetails,
    azurePipelinesDetails,
    elasticDetails,
    lokiDetails,
    splunkDetails,
    datadogDetails,
  };
}
