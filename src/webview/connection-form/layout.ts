import { CONNECTION_TYPES } from '../../core/connections/connection-form';
import type { FormActions, FormApi, FormElements, FormState } from './context';
import { h, type Child } from './dom';

/**
 * The form's page: the list of steps, the four steps with nothing in them yet, the footer, and the
 * pane beside them that shows what the test found. The other modules fill these in.
 */
export function buildLayout(api: FormApi, s: FormState, act: FormActions, root: HTMLElement): FormElements {
  const title = h('h1', {}, 'Add connection');
  // What a connection is shows from the i beside the title, on hover or focus, like the type cards' i.
  const heading = h(
    'div',
    'form-title',
    title,
    h(
      'button',
      {
        type: 'button',
        class: 'type-info',
        'aria-label': 'About connections',
        'aria-describedby': 'connection-about',
      },
      'i',
    ),
    h(
      'span',
      { class: 'type-description', id: 'connection-about', role: 'tooltip' },
      `A connection searches the logs in ${new Intl.ListFormat('en', { type: 'disjunction' }).format(
        CONNECTION_TYPES.map((entry) => entry.label),
      )} beside your local runs. It only reads, and nothing is saved until you add it.`,
    ),
  );
  const lead = h('p', 'lead', 'Every connection is read-only, and passwords and keys stay in VS Code secret storage.');
  const types = h('div', { class: 'type-groups', role: 'radiogroup', 'aria-label': 'What to connect' });
  const details = h('div', 'details');
  const testButton = h(
    'button',
    { type: 'button', class: 'secondary', onclick: () => act.runTest() },
    'Test connection',
  );
  const testStatus = h('div', { class: 'test-status', role: 'status', 'aria-live': 'polite' });
  /** What a good test found, such as the tables it can read. */
  const found = h('div', 'found');
  const logs = h('div', 'logs');
  const labelInput = h('input', {
    id: 'field-label',
    type: 'text',
    spellcheck: 'false',
    autocomplete: 'off',
    oninput: () => {
      s.draft.label = labelInput.value;
      s.labelEdited = true;
      act.updateFooter();
    },
    onkeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter') act.save();
    },
  });
  const saveButton = h('button', { type: 'button', onclick: () => act.save() }, 'Add connection');
  const cancelButton = h(
    'button',
    { type: 'button', class: 'secondary', onclick: () => api.postMessage({ type: 'cancel' }) },
    'Cancel',
  );
  const backButton = h('button', { type: 'button', class: 'secondary', onclick: () => act.go(s.current - 1) }, 'Back');
  const nextButton = h('button', { type: 'button', onclick: () => act.next() }, 'Next');
  const footerNote = h('span', { class: 'footer-note', role: 'status', 'aria-live': 'polite' });

  const step = (name: string, heading: Child, ...children: Child[]) =>
    h(
      'section',
      { class: 'step', 'aria-labelledby': `step-${name}`, hidden: true },
      h('h2', { id: `step-${name}`, tabindex: '-1' }, heading),
      ...children,
    );
  const connectHeading = h('span', {}, 'Connect');
  /** Step 3 is Logs for a log service, and an optional log table for a database. */
  const logsHeading = h('span', {}, 'Logs');
  const typeStep = step('type', 'What are you connecting?', lead, types);
  const connectStep = step('connect', connectHeading, details);
  const logsStep = step('logs', logsHeading, logs);
  const nameStep = step(
    'name',
    'Name',
    h('div', 'field', h('label', { for: 'field-label' }, 'Shown in the Sources list'), labelInput),
  );
  const sections = [typeStep, connectStep, logsStep, nameStep];
  /** The shown step, which scrolls by itself in a wide panel. */
  const body = h('div', 'wizard-body', ...sections);
  /** The list of steps: each a button that shows it, with where it stands under its name. */
  const stepButtons = sections.map((_, index) => {
    const marker = h('span', { class: 'wizard-marker', 'aria-hidden': 'true' }, String(index + 1));
    const name = h('span', 'wizard-name');
    const summary = h('span', 'wizard-summary');
    const button = h(
      'button',
      { type: 'button', class: 'wizard-step', onclick: () => act.go(index) },
      marker,
      h('span', 'wizard-text', name, summary),
    );
    return { button, marker, name, summary };
  });
  root.replaceChildren(
    h(
      'main',
      'form',
      h(
        'nav',
        { class: 'wizard-nav', 'aria-label': 'Steps' },
        heading,
        h('div', 'wizard-steps', ...stepButtons.map((item) => item.button)),
      ),
      h(
        'div',
        'wizard-main',
        body,
        h('footer', {}, cancelButton, footerNote, h('div', 'buttons', backButton, nextButton, saveButton)),
      ),
      h(
        'aside',
        { class: 'wizard-result', 'aria-label': 'Test result' },
        h('div', 'result-header', h('strong', {}, 'Test result'), testButton),
        testStatus,
        found,
      ),
    ),
  );

  return {
    title,
    types,
    details,
    testButton,
    testStatus,
    found,
    logs,
    labelInput,
    saveButton,
    backButton,
    nextButton,
    footerNote,
    connectHeading,
    logsHeading,
    logsStep,
    nameStep,
    sections,
    body,
    stepButtons,
  };
}
