import { connectionKind } from '../../core/connections/connection-types';
import { CONNECTION_TYPES, emptyDraft, suggestedLabel, type FormUpdate } from '../../core/connections/connection-form';
import { MAPPED_FIELDS } from '../../core/connections/connections';
import { createState, type FormActions, type FormApi, type FormContext } from './context';
import { createDatabases } from './details-databases';
import { createServices } from './details-services';
import { createFields } from './fields';
import { buildLayout } from './layout';
import { createLogsStep } from './logs-step';
import { createPreview } from './preview';
import { createSteps } from './steps';
import { createTestPane } from './test-pane';
import { createTypeStep } from './type-step';
import type { Child } from './dom';

export type { FormApi } from './context';

/**
 * The Connection form: four steps shown one at a time. What to connect, a log
 * service or a database; how to sign in; which table holds logs if a database
 * has one, with a preview of its rows; and a name. A list of the steps says
 * where each stands, and a pane beside them shows what the test found.
 * A later step opens once the earlier ones are done, and nothing typed is lost
 * when a test fails or a step is left.
 *
 * The state lives in one object and the steps in modules that reach each other
 * through `act`; this file builds the page, wires the modules, and answers the
 * extension's messages.
 */
export function createConnectionForm(api: FormApi, root: HTMLElement) {
  const s = createState();
  const act = {} as FormActions;
  const el = buildLayout(api, s, act, root);
  const ctx: FormContext = { api, s, el, act };
  const { details, connectHeading, title, labelInput } = el;

  Object.assign(act, createFields(ctx), {
    /** What a test covers: everything but the name. */
    tested: () => JSON.stringify({ ...s.draft, label: '' }),
    renderDetails,
  });
  const services = createServices(ctx);
  const databases = createDatabases(ctx);
  Object.assign(
    act,
    createSteps(ctx),
    createTypeStep(ctx),
    createTestPane(ctx),
    createLogsStep(ctx),
    createPreview(ctx),
  );

  /** How to connect: the fields of the chosen type. */
  function renderDetails(): void {
    const children: Child[] = [];
    switch (s.draft.type) {
      case 'postgres':
      case 'mysql':
        children.push(...databases.serverDetails());
        break;
      case 'mongodb':
        children.push(...databases.mongoDetails());
        break;
      case 'sqlite':
        children.push(...databases.sqliteDetails());
        break;
      case 'datadog':
        children.push(...services.datadogDetails());
        break;
      case 'cloudwatch':
        children.push(...services.cloudwatchDetails());
        break;
      case 'loki':
        children.push(...services.lokiDetails());
        break;
      case 'elasticsearch':
        children.push(...services.elasticDetails());
        break;
      case 'gcp':
        children.push(...services.gcpDetails());
        break;
      case 'azure':
        children.push(...services.azureDetails());
        break;
      case 'github-actions':
        children.push(...services.githubDetails());
        break;
      case 'gitlab-ci':
        children.push(...services.gitlabDetails());
        break;
    }
    details.replaceChildren(...children.filter((child): child is Node | string => !!child));
    connectHeading.textContent = `Connect to ${connectionKind(s.draft.type).label}`;
    act.updateErrors();
  }

  function receive(update: FormUpdate): void {
    switch (update.type) {
      case 'init':
        s.mode = update.mode;
        s.category = update.mode === 'add' ? update.category : undefined;
        s.showAllTypes = false;
        s.draft = update.draft;
        // From a group of the Add logs menu, start on that kind of store; a draft already moved elsewhere shows all.
        const wanted = s.category;
        if (wanted && CONNECTION_TYPES.find((entry) => entry.type === s.draft.type)?.kind !== wanted) {
          const first = CONNECTION_TYPES.find((entry) => entry.kind === wanted);
          if (first && s.draft.type === emptyDraft().type) s.draft = emptyDraft(first.type);
          else s.showAllTypes = true;
        }
        s.secretSaved = update.secret;
        s.secretFor = update.secretKey;
        s.profiles = update.profiles;
        s.sites = update.sites;
        s.savedMapping = update.mapping;
        s.entry = s.mode === 'edit' ? 'fields' : 'url';
        // A name typed before the form came back in a new view is kept, not replaced by a suggestion.
        s.labelEdited = s.mode === 'edit' || (!!s.draft.label && s.draft.label !== suggestedLabel(s.draft));
        if (!s.labelEdited) s.draft.label = suggestedLabel(s.draft);
        labelInput.value = s.draft.label;
        title.textContent =
          s.mode === 'edit'
            ? `Edit ${s.draft.label}`
            : s.category === 'database'
              ? 'Query a database'
              : 'Add connection';
        // The type of a saved connection cannot change, so editing starts at how it connects.
        s.current = s.mode === 'edit' ? 1 : 0;
        s.visited = s.current;
        act.renderTypes();
        renderDetails();
        act.updateTest();
        act.renderLogs();
        act.updateFooter();
        // A saved connection is tested straight away, so its tables are there to change.
        if (s.mode === 'edit' && act.result().connection) act.runTest();
        else act.focusStep();
        return;
      case 'tested':
        // A field changed while the test ran: its answer is about a connection the form no longer shows.
        s.test =
          act.tested() !== s.testing
            ? { state: 'stale' }
            : update.ok
              ? { state: 'ok', detail: update.detail, tables: update.tables }
              : { state: 'failed', error: update.error };
        act.updateTest();
        if (s.test.state === 'ok') {
          const tables = s.test.tables ?? [];
          // The table chosen before, or the saved one when editing, is chosen again if it is still there.
          // Its columns are read again, since the test may have opened another database, keeping the choices made.
          if (s.table && s.mapping.timestamp)
            s.savedMapping = { ...s.mapping, table: s.table, timestamp: s.mapping.timestamp };
          // None chosen by hand stays None; only no choice yet falls back to the saved table.
          const again = s.table === null ? undefined : (s.table ?? s.savedMapping?.table);
          if (again && tables.includes(again)) act.chooseTable(again);
          else if (s.table && !tables.includes(s.table)) act.chooseTable(undefined);
          // A database needs no log table: unless one was saved, it starts as None.
          else if (
            s.table === undefined &&
            !s.savedMapping &&
            !connectionKind(s.draft.type).service &&
            !connectionKind(s.draft.type).mappingRequired
          )
            s.table = null;
        }
        act.renderLogs();
        act.updateFooter();
        return;
      case 'columns':
        if (update.table !== s.table) return;
        if ('error' in update) {
          s.columnsState = 'failed';
          s.columnsError = `Could not read ${update.table}: ${update.error}`;
        } else {
          s.columns = update.columns;
          s.rows = update.rows;
          s.previewError = update.previewError ?? '';
          const saved = s.savedMapping?.table === update.table ? s.savedMapping : undefined;
          s.mapping = {};
          for (const role of MAPPED_FIELDS) {
            const column = saved ? saved[role] : update.suggested[role];
            if (column && s.columns.some((info) => info.name === column)) s.mapping[role] = column;
          }
          // The saved mapping is used once; choosing the table again starts from the guesses.
          if (saved) s.savedMapping = undefined;
          s.columnsState = 'ready';
        }
        act.renderLogs();
        act.updateFooter();
        return;
      case 'file':
        s.draft.path = update.path;
        s.outsideWorkspace = update.outside;
        renderDetails();
        act.changed('path');
        return;
      case 'saveFailed':
        s.saving = false;
        s.saveError = update.error;
        act.updateFooter();
        return;
    }
  }

  act.updateFooter();
  return { receive };
}
