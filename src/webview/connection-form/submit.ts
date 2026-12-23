import { type LogTableMapping } from '../../core/connections/connections';
import { connectionKind } from '../../core/connections/connection-types';
import type { FormContext } from './context';

/** The form's one button, which connects and then saves, and what it still waits for. */
export function createSubmit(ctx: FormContext) {
  const { api, s, act } = ctx;
  const { form, nameField, details, logs, submitButton, backButton, removeButton, status } = ctx.el;

  /** The failure shown now, brought into view once. */
  let said = '';

  /** What a connection that opened still needs before it can be saved, or undefined when nothing. */
  function missing(): string | undefined {
    const kind = connectionKind(s.draft.type);
    if (!kind.service) {
      const word = kind.container ?? 'table';
      if (s.table === undefined || (s.table === null && kind.mappingRequired))
        return `Choose the log ${word}${kind.mappingRequired ? '' : ', or None'}.`;
      if (s.table && s.columnsState === 'loading') return `Reading ${s.table}…`;
      if (s.table && !s.mapping.timestamp) return 'Choose the time column.';
    }
    return s.draft.label.trim() ? undefined : 'Give the connection a name.';
  }

  function save(): void {
    if (s.test.state !== 'ok' || missing() || s.saving) return;
    s.saving = true;
    s.wantsSave = false;
    s.error = '';
    update();
    const mapping: LogTableMapping | null =
      connectionKind(s.draft.type).service || !s.table ? null : ({ table: s.table, ...s.mapping } as LogTableMapping);
    api.postMessage({ type: 'save', draft: s.draft, mapping });
  }

  /** Connect when the fields changed since the last good answer, then save. */
  function submit(): void {
    s.wantsSave = true;
    if (s.test.state === 'ok') {
      s.error = missing() ?? '';
      if (s.error) update();
      else save();
    } else act.connect();
  }

  /** What was asked for goes on once the store answered, or its table was read. */
  function proceed(): void {
    if (s.wantsSave && s.test.state === 'ok' && !missing()) save();
    else update();
  }

  function update(): void {
    const { state } = s.test;
    const adding = s.mode === 'add';
    // A new database asks for its log table on a page of its own, once it has answered.
    const table = adding && state === 'ok' && !connectionKind(s.draft.type).service;
    const connecting = state === 'running' && (adding || s.wantsSave);
    form.hidden = s.phase !== 'connect';
    nameField.hidden = adding && !table;
    details.hidden = table;
    logs.hidden = state !== 'ok' || connectionKind(s.draft.type).service;
    submitButton.disabled = connecting || s.saving;
    submitButton.textContent = s.saving
      ? 'Saving…'
      : connecting
        ? 'Connecting…'
        : !adding
          ? 'Save'
          : table
            ? 'Add connection'
            : state === 'failed'
              ? 'Try again'
              : 'Connect';
    backButton.hidden = !table;
    removeButton.hidden = adding;
    const failed = s.error || (s.test.state === 'failed' ? s.test.error : '');
    status.classList.toggle('error', !!failed);
    status.textContent = failed || (s.test.state === 'ok' && (table || !adding) ? s.test.detail : '');
    if (failed && !said) submitButton.scrollIntoView?.({ block: 'nearest' });
    said = failed;
    ctx.changed();
  }

  /** Back from the log table to how the database is reached. */
  function back(): void {
    s.test = { state: 'idle' };
    s.error = '';
    s.wantsSave = false;
    update();
    act.focus();
  }

  return { save, submit, proceed, update, back };
}
