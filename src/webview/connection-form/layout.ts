import type { FormActions, FormApi, FormElements, FormState } from './context';
import { h } from './dom';

/** The page: which store, then how to reach it with one button, and for a database, which table holds its logs. */
export function buildLayout(
  api: FormApi,
  s: FormState,
  act: FormActions,
  root: HTMLElement,
  remove: () => void,
): FormElements {
  const picker = h('div', { class: 'conn-pick', hidden: true });
  const details = h('div', 'details');
  const logs = h('div', { class: 'logs', hidden: true });
  const labelInput = h('input', {
    id: 'field-label',
    type: 'text',
    spellcheck: 'false',
    autocomplete: 'off',
    oninput: () => {
      s.draft.label = labelInput.value;
      s.labelEdited = true;
      s.typed = true;
    },
    onkeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter') act.submit();
    },
  });
  const nameField = h('div', { class: 'field', hidden: true }, h('label', { for: 'field-label' }, 'Name'), labelInput);
  const button = (text: string, className: string, onclick: () => void) =>
    h('button', { type: 'button', class: className, onclick }, text);
  const submitButton = button('Connect', 'conn-button primary', () => act.submit());
  const backButton = button('Back', 'conn-button', () => act.back());
  const removeButton = button('Remove connection', 'conn-remove', remove);
  /** What the store answered, or why it could not be opened. */
  const status = h('p', { class: 'conn-status', role: 'status', 'aria-live': 'polite' });
  const form = h(
    'div',
    { class: 'conn-fields', hidden: true },
    nameField,
    details,
    logs,
    status,
    h(
      'div',
      'conn-bar',
      submitButton,
      backButton,
      button('Cancel', 'conn-button', () => api.postMessage({ type: 'cancel' })),
      h('p', 'conn-dim', 'Logline only reads. Passwords and keys stay in VS Code secret storage.'),
      removeButton,
    ),
  );
  root.replaceChildren(picker, form);
  return { picker, form, nameField, details, logs, labelInput, submitButton, backButton, removeButton, status };
}
