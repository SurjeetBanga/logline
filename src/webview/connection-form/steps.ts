import { type LogTableMapping } from '../../core/connections/connections';
import { connectionKind } from '../../core/connections/connection-types';
import { TEST_SUMMARY, type FormContext } from './context';
/** Which step shows, what stops it from being left, and the footer with Save. */
export function createSteps(ctx: FormContext) {
  const { api, s, act } = ctx;
  const { body, sections, stepButtons, backButton, nextButton, saveButton, footerNote, logsHeading } = ctx.el;
  /** What stops a step from being left for the next, or undefined when nothing does. */
  function blockedAt(index: number): string | undefined {
    if (index === 1) {
      if (s.test.state === 'running') return 'Testing the connection…';
      if (s.test.state !== 'ok') return 'Test the connection to continue.';
    }
    if (index === 2) {
      const kind = connectionKind(s.draft.type);
      if (!kind.service) {
        const word = kind.container ?? 'table';
        if (s.table === undefined || (s.table === null && kind.mappingRequired))
          return `Choose the log ${word}${kind.mappingRequired ? '' : ', or None'}.`;
        if (s.table && s.columnsState !== 'ready') return `Reading ${s.table}…`;
        if (s.table && !s.mapping.timestamp) return 'Choose the time column.';
      }
    }
    if (index === 3 && !s.draft.label.trim()) return 'Give the connection a name.';
    return undefined;
  }

  /** Whether a step can be shown: every step before it needs nothing more. */
  function reachable(index: number): boolean {
    for (let before = 0; before < index; before++) if (blockedAt(before)) return false;
    return true;
  }

  function go(index: number): void {
    if (index < 0 || index >= sections.length || !reachable(index)) return;
    s.current = index;
    updateFooter();
    focusStep();
  }

  /** On Connect, the way on is the test: Next runs it until it has passed. */
  function next(): void {
    if (s.current === 1 && s.test.state !== 'ok') act.runTest();
    else go(s.current + 1);
  }

  /** Focus goes to the shown step's first control, or its heading when it has none to use. */
  function focusStep(): void {
    const section = sections[s.current];
    if (!section) return;
    const controls = [...section.querySelectorAll<HTMLInputElement>('input, select, textarea')];
    const first = controls.find((control) => !control.disabled && (control.type !== 'radio' || control.checked));
    // The step starts at its top: the chosen type's card, say, may sit below the fold of a short panel.
    (first ?? section.querySelector<HTMLElement>('h2'))?.focus({ preventScroll: true });
    body.scrollTop = 0;
  }

  /** A step whose way in closed, such as after a s.test that failed, gives way to the one that needs attention. */
  function settle(): void {
    while (s.current > 0 && !reachable(s.current)) s.current--;
  }

  function stepSummary(index: number): string {
    const kind = connectionKind(s.draft.type);
    if (index === 0) return kind.label;
    if (index === 1) return TEST_SUMMARY[s.test.state];
    if (index === 2) {
      if (kind.service) return 'No table needed';
      return s.table ?? (s.table === null ? 'None' : kind.mappingRequired ? 'Required' : 'Optional');
    }
    return s.draft.label.trim() || 'Not named yet';
  }

  function renderSteps(): void {
    if (s.current < 0) return;
    settle();
    s.visited = Math.max(s.visited, s.current);
    const last = sections.length - 1;
    const names = ['Type', 'Connect', logsHeading.textContent ?? 'Logs', 'Name'];
    sections.forEach((section, index) => (section.hidden = index !== s.current));
    stepButtons.forEach((item, index) => {
      const open = reachable(index);
      const done = open && index !== s.current && index <= s.visited && !blockedAt(index);
      item.button.className = `wizard-step${index === s.current ? ' current' : ''}${done ? ' done' : ''}`;
      item.button.disabled = !open;
      item.button.setAttribute('aria-current', index === s.current ? 'step' : 'false');
      item.marker.textContent = done ? '✓' : String(index + 1);
      item.name.textContent = names[index];
      item.summary.textContent = stepSummary(index);
    });
    backButton.hidden = s.current === 0;
    nextButton.hidden = s.current === last;
    saveButton.hidden = s.current !== last;
    const testFirst = s.current === 1 && s.test.state !== 'ok';
    nextButton.disabled = s.test.state === 'running' ? s.current === 1 : !testFirst && !!blockedAt(s.current);
    nextButton.textContent = !testFirst ? 'Next' : s.test.state === 'running' ? 'Testing…' : 'Test connection';
  }

  /** What still stands between the form and Save, or undefined when it can be saved. */
  function missing(): string | undefined {
    return blockedAt(1) ?? blockedAt(2) ?? blockedAt(3);
  }

  function updateFooter(): void {
    settle();
    const blocked = missing();
    // The footer says what the shown step still needs; the last one, what is left before Save.
    const needed = s.current === sections.length - 1 ? blocked : blockedAt(s.current);
    saveButton.disabled = s.saving || !!blocked;
    saveButton.textContent = s.saving ? 'Saving…' : s.mode === 'edit' ? 'Save changes' : 'Add connection';
    footerNote.className = `footer-note${s.saveError ? ' error' : ''}`;
    footerNote.textContent = s.saveError || needed || '';
    renderSteps();
  }

  function save(): void {
    if (missing() || s.saving) return;
    s.saving = true;
    s.saveError = '';
    updateFooter();
    const chosen: LogTableMapping | null =
      connectionKind(s.draft.type).service || !s.table ? null : ({ table: s.table, ...s.mapping } as LogTableMapping);
    api.postMessage({ type: 'save', draft: s.draft, mapping: chosen });
  }

  return { blockedAt, reachable, go, next, focusStep, settle, renderSteps, missing, updateFooter, save };
}
