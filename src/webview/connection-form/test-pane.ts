import { connectionKind } from '../../core/connections/connection-types';
import { h } from './dom';
import { FOUND_TABLES, SERVER_TYPES, TEST_SUMMARY, type FormContext } from './context';
/** The test: running it, its answer, and the tables it found. */
export function createTestPane(ctx: FormContext) {
  const { api, s, act } = ctx;
  const { details, testButton, testStatus, found } = ctx.el;
  function runTest(): void {
    if (s.test.state === 'running') return;
    s.showErrors = true;
    act.updateErrors();
    if (s.entry === 'url' && s.urlInvalid && SERVER_TYPES.includes(s.draft.type)) {
      details.querySelector<HTMLElement>('#field-url-entry')?.focus();
      s.test = { state: 'failed', error: 'Enter a URL Logline can read, or use Fields.' };
      updateTest();
      act.updateFooter();
      return;
    }
    const { connection, errors } = act.result();
    if (!connection) {
      const first = Object.keys(errors)[0];
      details.querySelector<HTMLElement>(`#field-${first}`)?.focus();
      s.test = { state: 'failed', error: Object.values(errors)[0] ?? 'Fill in the connection first.' };
      updateTest();
      act.updateFooter();
      return;
    }
    s.test = { state: 'running' };
    s.testing = act.tested();
    updateTest();
    act.updateFooter();
    api.postMessage({ type: 'test', draft: s.draft });
  }

  function updateTest(): void {
    testButton.disabled = s.test.state === 'running';
    testButton.textContent =
      s.test.state === 'running' ? 'Testing…' : s.test.state === 'ok' ? 'Test again' : 'Test connection';
    testStatus.className = `test-status ${s.test.state}`;
    testStatus.textContent =
      s.test.state === 'ok'
        ? `✓ ${TEST_SUMMARY.ok} · ${s.test.detail}`
        : s.test.state === 'failed'
          ? s.test.error
          : s.test.state === 'stale'
            ? `${TEST_SUMMARY.stale}. Test again to continue.`
            : s.test.state === 'running'
              ? TEST_SUMMARY.running
              : '';
    renderFound();
    // The steps follow with the footer, which every caller updates next.
  }

  /** Under the test's answer: the tables it can read, or what a s.test is for before one has run. */
  function renderFound(): void {
    if (s.test.state === 'idle') {
      found.replaceChildren(
        h('p', { className: 'hint' }, 'Test the connection to see what Logline can reach. Nothing is saved yet.'),
      );
      return;
    }
    const tables = s.test.state === 'ok' ? (s.test.tables ?? []) : [];
    if (!tables.length) {
      found.replaceChildren();
      return;
    }
    const word = connectionKind(s.draft.type).container ?? 'table';
    const shown = tables.slice(0, FOUND_TABLES);
    found.replaceChildren(
      h('div', { className: 'found-caption' }, `${tables.length} ${word}${tables.length === 1 ? '' : 's'}`),
      h(
        'ul',
        { className: 'found-list' },
        ...shown.map((name) => h('li', { title: name }, name)),
        tables.length > shown.length
          ? h('li', { className: 'more' }, `and ${tables.length - shown.length} more`)
          : undefined,
      ),
    );
  }

  return { runTest, updateTest, renderFound };
}
