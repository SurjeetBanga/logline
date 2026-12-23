import { SERVER_TYPES, type FormContext } from './context';

/** Opening the store with what was typed, before anything is saved. */
export function createTest(ctx: FormContext) {
  const { api, s, act } = ctx;
  const { details } = ctx.el;

  /** Point at a field that stops the connection from being opened. */
  function refuse(field: string, error: string): void {
    const input = details.querySelector<HTMLElement>(`#field-${field}`);
    // It may be among the options that are folded away.
    const more = input?.closest?.('details');
    if (more) more.open = true;
    input?.focus();
    s.test = { state: 'failed', error };
    act.update();
  }

  function connect(): void {
    if (s.test.state === 'running') return;
    s.showErrors = true;
    s.error = '';
    act.updateErrors();
    if (s.entry === 'url' && s.urlInvalid && SERVER_TYPES.includes(s.draft.type))
      return refuse('url-entry', 'Enter an address Logline can read, or use Fields.');
    const { connection, errors } = act.result();
    const [first] = Object.entries(errors);
    if (!connection) return refuse(first?.[0] ?? '', first?.[1] ?? 'Fill in the connection first.');
    s.test = { state: 'running' };
    s.testing = act.tested();
    act.update();
    api.postMessage({ type: 'test', draft: s.draft });
  }

  return { connect };
}
