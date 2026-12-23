import { connectionKind } from '../../core/connections/connection-types';
import { draftUrl, suggestedLabel, type FormUpdate } from '../../core/connections/connection-form';
import { MAPPED_FIELDS } from '../../core/connections/connections';
import { createState, type FormActions, type FormApi, type FormContext } from './context';
import { createDatabases } from './details-databases';
import { createServices } from './details-services';
import { createFields } from './fields';
import { buildLayout } from './layout';
import { createLogsStep } from './logs-step';
import { createPreview } from './preview';
import { createPicker } from './picker';
import { createSubmit } from './submit';
import { createTest } from './test';
import type { Child } from './dom';

export type { FormApi } from './context';

/** What the page around the form does with it. */
export interface FormPage {
  /** The form's store, or how far it is, changed. */
  changed(): void;
  /** Remove connection was pressed on a saved one. */
  remove(): void;
}

/**
 * The form that adds a connection or changes a saved one: which store, how to reach it, and for a
 * database, which table holds its logs. One button connects and saves; nothing is saved before the
 * store has answered, and nothing typed is lost when it does not.
 *
 * The state lives in one object and the parts in modules that reach each other through `act`; this
 * file wires the modules, and answers the extension's messages.
 */
export function createConnectionForm(api: FormApi, root: HTMLElement, page: FormPage) {
  const s = createState();
  const act = {} as FormActions;
  const el = buildLayout(api, s, act, root, () => page.remove());
  const ctx: FormContext = { api, s, el, act, changed: () => page.changed() };
  const { details, labelInput, form } = el;

  Object.assign(act, createFields(ctx), {
    /** What a test covers: everything but the name. */
    tested: () => JSON.stringify({ ...s.draft, label: '' }),
    renderDetails,
    focus,
  });
  const services = createServices(ctx);
  const databases = createDatabases(ctx);
  Object.assign(act, createSubmit(ctx), createPicker(ctx), createTest(ctx), createLogsStep(ctx), createPreview(ctx));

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
      case 'splunk':
        children.push(...services.splunkDetails());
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
      case 'azure-pipelines':
        children.push(...services.azurePipelinesDetails());
        break;
      case 'gitlab-ci':
        children.push(...services.gitlabDetails());
        break;
    }
    details.replaceChildren(...children.filter((child): child is Node | string => !!child));
    act.updateErrors();
  }

  /** To the first field to fill in, else the first there is, else the button. */
  function focus(): void {
    if (s.phase === 'pick') return act.focusPicker();
    const fields = [...form.querySelectorAll<HTMLInputElement>('input, select, textarea')].filter(
      (field) => !field.closest?.('[hidden], details:not([open])') && field.type !== 'radio',
    );
    (fields.find((field) => !field.value) ?? fields[0] ?? el.submitButton).focus({ preventScroll: true });
  }

  function receive(update: FormUpdate): void {
    switch (update.type) {
      case 'init':
        s.mode = update.mode;
        s.category = update.mode === 'add' ? update.category : undefined;
        s.draft = update.draft;
        s.secretSaved = update.secret;
        s.secretFor = update.secretKey;
        s.profiles = update.profiles;
        s.sites = update.sites;
        s.savedMapping = update.mapping;
        // An address without a user or a database cannot be shown as one.
        s.entry = s.mode === 'edit' && !draftUrl(s.draft) ? 'fields' : 'url';
        // A name typed before the form came back in a new view is kept, not replaced by a suggestion.
        s.labelEdited = s.mode === 'edit' || (!!s.draft.label && s.draft.label !== suggestedLabel(s.draft));
        if (!s.labelEdited) s.draft.label = suggestedLabel(s.draft);
        labelInput.value = s.draft.label;
        // A store is chosen first, unless one is being edited, was found in the project, or was chosen before the
        // panel was made anew.
        s.phase = s.mode === 'add' && !update.found && !update.resumed ? 'pick' : 'connect';
        el.picker.hidden = s.phase !== 'pick';
        act.renderPicker();
        renderDetails();
        act.renderLogs();
        act.update();
        act.focus();
        // One that still needs something, such as a token, is left to fill in.
        if (update.found && !Object.keys(act.result().errors).length) act.submit();
        // A saved connection is opened straight away, so its tables are there to change.
        else if (s.mode === 'edit' && act.result().connection) act.connect();
        return;
      case 'tested':
        if (act.tested() !== s.testing) {
          // A field changed meanwhile: the answer is about a connection the form no longer shows.
          s.test = { state: 'idle' };
          if (s.wantsSave) act.connect();
          else act.update();
          return;
        }
        s.test = update.ok
          ? { state: 'ok', detail: update.detail, tables: update.tables }
          : { state: 'failed', error: update.error };
        // A new database is saved once its log table is chosen, or left out, on the page this opens.
        if (s.mode === 'add' && !connectionKind(s.draft.type).service) s.wantsSave = false;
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
        act.proceed();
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
        act.proceed();
        return;
      case 'file':
        s.draft.path = update.path;
        s.outsideWorkspace = update.outside;
        renderDetails();
        act.changed('path');
        return;
      case 'saveFailed':
        s.saving = false;
        s.error = update.error;
        act.update();
        return;
    }
  }

  return {
    receive,
    /** The store being connected, once chosen, and whether it is being opened or could not be. */
    state: () => ({
      picking: s.phase !== 'connect',
      type: s.draft.type,
      label: s.draft.label.trim(),
      failed: s.test.state === 'failed',
    }),
    /** Whether anything was typed that leaving the form would lose. */
    dirty: () => s.touched.size > 0 || s.typed,
  };
}
