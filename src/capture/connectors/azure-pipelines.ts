import { AZURE_DEVOPS_URL } from '../../core/connections/azure-devops';
import type { CiJob } from '../../core/connections/ci-log';
import type { AzurePipelinesConnection } from '../../core/connections/connections';
import { CiConnector, count, safeJson, text, type CiRun } from './ci';
import { object, requestJson, retryAfter, type Fetch, type Json } from './http';

const API_VERSION = '7.1';
/** A run that ended this way has jobs worth reading. One partly succeeds when a step that failed was allowed to. */
const FAILED = new Set(['failed', 'canceled', 'partiallySucceeded']);
const FAILED_JOB = new Set(['failed', 'canceled', 'abandoned', 'succeededWithIssues']);
/** Far more logs than a run has, so a run's id and a log's make one number. */
const LOGS_PER_RUN = 100_000;

export interface AzureDevOpsAuth {
  /** A token for the Microsoft account VS Code is signed in to, asking to sign in only when `interactive`. */
  token(request: { tenant?: string; interactive: boolean }): Promise<string | undefined>;
  /** The branch checked out in the workspace, for a connection that names none. */
  branch(): Promise<string | undefined>;
}

const signInAgain = (organization: string) =>
  new Error(
    `Azure DevOps refused the sign-in. Sign in to VS Code with a Microsoft account that can open the ${organization} organization; if it is a guest there, add the organization's Directory ID to the connection.`,
  );

function problem(status: number, headers: Headers, body: string, { organization, project }: AzurePipelinesConnection) {
  const detail = (text(object(safeJson(body)).message) ?? '').trim().slice(0, 300);
  if (status === 401 || (status >= 300 && status < 400)) return signInAgain(organization);
  if (status === 429)
    return retryAfter('Azure DevOps’s rate limit was reached.', (Number(headers.get('retry-after')) || 60) * 1000);
  if (status === 403) return new Error(`Azure DevOps refused the request (403${detail ? `: ${detail}` : ''}).`);
  if (status === 404)
    return new Error(`Azure DevOps has no project ${project} in ${organization} that this account can read.`);
  return new Error(`Azure DevOps answered ${status}${detail ? `: ${detail}` : ''}.`);
}

/** The runs of an Azure DevOps project's pipelines as logs: the jobs that failed in its newest failed runs. */
export class AzurePipelinesConnector extends CiConnector {
  protected readonly system = 'Azure Pipelines';
  protected readonly runNoun = 'run';
  protected readonly failed = FAILED;
  protected readonly where: string;
  private readonly organization: string;
  private readonly project: string;

  constructor(
    readonly connection: AzurePipelinesConnection,
    private readonly auth: AzureDevOpsAuth,
    private readonly timeoutMs: () => number,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
  ) {
    super();
    this.where = `${connection.organization}/${connection.project}`;
    this.organization = `${AZURE_DEVOPS_URL}/${encodeURIComponent(connection.organization)}`;
    this.project = `${this.organization}/${encodeURIComponent(connection.project)}`;
  }

  private async token(interactive: boolean): Promise<string> {
    const { tenant } = this.connection;
    const token = await this.auth.token({ ...(tenant ? { tenant } : {}), interactive });
    if (!token)
      throw new Error(
        interactive
          ? 'Sign in to Microsoft in VS Code to read the pipelines of this project.'
          : 'VS Code is not signed in to Microsoft. Run a search on this connection to sign in again.',
      );
    return token;
  }

  protected override async signIn(interactive: boolean): Promise<void> {
    await this.token(interactive);
  }

  private async request(
    url: string,
    params: Record<string, string> = {},
    signal?: AbortSignal,
    accept = 'application/json',
  ): Promise<{ json?: Json; text: string }> {
    const token = await this.token(false);
    const answer = await requestJson({
      service: 'Azure DevOps at dev.azure.com',
      url: `${url}?${new URLSearchParams({ ...params, 'api-version': API_VERSION }).toString()}`,
      method: 'GET',
      headers: {
        accept,
        authorization: `Bearer ${token}`,
        // Without it, a refused token is sent to a sign-in page instead.
        'X-TFS-FedAuthRedirect': 'Suppress',
      },
      timeoutMs: this.timeoutMs(),
      signal,
      fetcher: this.fetcher,
    });
    // A token it does not know is answered with a page to sign in on, as a success.
    if (answer.status === 203 || (answer.ok && /^\s*<!doctype html/i.test(answer.text)))
      throw signInAgain(this.connection.organization);
    if (!answer.ok) throw problem(answer.status, answer.headers, answer.text, this.connection);
    return { ...(answer.json ? { json: answer.json } : {}), text: answer.text };
  }

  protected async branch(): Promise<string | undefined> {
    return this.connection.branch ?? (await this.auth.branch());
  }

  protected async fullName(): Promise<string | undefined> {
    const { json } = await this.request(
      `${this.organization}/_apis/projects/${encodeURIComponent(this.connection.project)}`,
    );
    const name = text(json?.name);
    return name && `${this.connection.organization}/${name}`;
  }

  /** Runs of the branch that finished in the range, newest first. */
  protected async runs(fromMs: number, toMs: number, signal?: AbortSignal, perPage = 50): Promise<CiRun[]> {
    const branch = await this.branch();
    const { json } = await this.request(
      `${this.project}/_apis/build/builds`,
      {
        $top: String(perPage),
        statusFilter: 'completed',
        // The times are those of the order.
        queryOrder: 'finishTimeDescending',
        minTime: new Date(fromMs).toISOString(),
        maxTime: new Date(toMs).toISOString(),
        ...(branch ? { branchName: `refs/heads/${branch}` } : {}),
      },
      signal,
    );
    if (!Array.isArray(json?.value)) throw new Error('Azure DevOps returned a response without runs.');
    return (json.value as unknown[])
      .map((item): CiRun => {
        const build = object(item);
        const web = text(object(object(build._links).web).href);
        const conclusion = text(build.result);
        const ref = text(build.sourceBranch)?.replace(/^refs\/heads\//, '');
        return {
          id: count(build.id),
          // Failed jobs run again finish the same run again.
          attempt: Date.parse(text(build.finishTime) ?? '') || 0,
          // A run's own name is `20261222.3`, or anything else its pipeline says; its id is in its address.
          number: count(build.id),
          workflow: text(object(build.definition).name) ?? 'pipeline',
          ...(ref ? { branch: ref } : {}),
          ...(text(build.sourceVersion) ? { sha: text(build.sourceVersion) } : {}),
          ...(conclusion ? { conclusion } : {}),
          ...(web ? { url: web } : {}),
          createdMs: Date.parse(text(build.queueTime) ?? '') || 0,
        };
      })
      .filter((run) => run.id > 0)
      .sort((a, b) => b.createdMs - a.createdMs);
  }

  protected async listFailedJobs(run: CiRun, signal?: AbortSignal): Promise<CiJob[]> {
    const { json } = await this.request(`${this.project}/_apis/build/builds/${run.id}/timeline`, {}, signal);
    // A run stopped before it started has no timeline.
    const records = (Array.isArray(json?.records) ? (json.records as unknown[]) : []).map(object);
    return records.flatMap((record, index) => {
      const conclusion = text(record.result);
      if (record.type !== 'Job' || !conclusion || !FAILED_JOB.has(conclusion)) return [];
      const log = count(object(record.log).id);
      const issues = (Array.isArray(record.issues) ? (record.issues as unknown[]) : []).map(object);
      // A job no agent took has no log, and its issues say why.
      const notes = issues.flatMap((issue) =>
        text(issue.message) ? [`##[${text(issue.type) ?? 'error'}]${text(issue.message)}`] : [],
      );
      if (!log && !notes.length) return [];
      const time = text(record.finishTime) ?? text(record.startTime);
      return [
        {
          run: run.number,
          runId: run.id,
          workflow: run.workflow,
          job: text(record.name) ?? 'job',
          // A job's own id is not a number; its log's is one of the run's. One without a log takes a number no log has.
          jobId: run.id * LOGS_PER_RUN + (log || LOGS_PER_RUN - 1 - index),
          ...(run.branch ? { branch: run.branch } : {}),
          ...(run.sha ? { sha: run.sha } : {}),
          conclusion,
          ...(run.url ? { url: `${run.url}&view=logs&j=${text(record.id) ?? ''}` } : {}),
          format: 'azure' as const,
          ...(log ? {} : { log: notes.map((note) => `${time ? `${time} ` : ''}${note}`).join('\n') }),
        },
      ];
    });
  }

  protected async readLog(job: CiJob, signal?: AbortSignal): Promise<string> {
    if (job.log !== undefined) return job.log;
    const url = `${this.project}/_apis/build/builds/${job.runId}/logs/${job.jobId % LOGS_PER_RUN}`;
    // The log starts with a byte order mark, which would hide its first line's time.
    return (await this.request(url, {}, signal, 'text/plain')).text.replace(/^\uFEFF/, '');
  }
}
