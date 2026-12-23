import {
  draftSecretKey,
  readDraft,
  suggestedLabel,
  type DraftField,
  type FormProfile,
} from '../../core/connections/connection-form';
import { h, type Child } from './dom';
import type { FieldOptions, FormContext } from './context';
/** The draft read as a connection, its errors, and the inputs the steps are made of. */
export function createFields(ctx: FormContext) {
  const { s, act } = ctx;
  const { details, labelInput } = ctx.el;
  function result() {
    return readDraft(s.draft, { secret: keepsSecret() });
  }

  /** Whether an empty password or key field keeps the saved one: not once the edit points elsewhere. */
  function keepsSecret(): boolean {
    return s.secretSaved && !s.draft.forgetSecret && draftSecretKey(s.draft) === s.secretFor;
  }

  function secretPlaceholder(): string {
    return keepsSecret() ? 'Saved. Leave empty to keep it.' : '';
  }

  /** The s.draft changed: a good s.test no longer covers it, so the later steps wait for a new one. */
  function changed(field?: DraftField): void {
    if (field) s.touched.add(field);
    s.typed = true;
    // A running test goes on: its answer is dropped, since the draft is no longer the one it was sent.
    if (s.test.state !== 'running') s.test = { state: 'idle' };
    s.wantsSave = false;
    if (!s.labelEdited) {
      s.draft.label = suggestedLabel(s.draft);
      labelInput.value = s.draft.label;
    }
    s.error = '';
    const placeholder = secretPlaceholder();
    for (const name of ['password', 'apiKey', 'appKey', 'token'])
      details.querySelector(`#field-${name}`)?.setAttribute('placeholder', placeholder);
    updateErrors();
    act.renderLogs();
    act.update();
  }

  function updateErrors(): void {
    // Read once for every field: each keystroke lands here.
    const { errors } = result();
    for (const node of details.querySelectorAll<HTMLElement>('[data-error-for]')) {
      const field = node.dataset.errorFor as DraftField;
      const message = s.showErrors || s.touched.has(field) ? errors[field] : undefined;
      node.textContent = message ?? '';
      node.hidden = !message;
      const input = details.querySelector<HTMLElement>(`#field-${node.dataset.errorFor}`);
      input?.setAttribute('aria-invalid', String(Boolean(message)));
    }
  }

  // ---- Inputs.

  let pressed = false;
  document.addEventListener('pointerdown', () => (pressed = true), true);
  for (const end of ['pointerup', 'pointercancel']) document.addEventListener(end, () => (pressed = false), true);

  /** An error moves what is below it, so one shown as a press leaves the field waits until its click has landed. */
  function showErrorsAfterPress(): void {
    if (!pressed) return updateErrors();
    document.addEventListener('pointerup', () => setTimeout(updateErrors), { once: true });
  }

  function field(name: DraftField, label: string, options: FieldOptions = {}): HTMLElement {
    let typed = false;
    const input = h(options.rows ? 'textarea' : 'input', {
      id: `field-${name}`,
      ...(options.rows ? { rows: options.rows } : { type: options.type ?? 'text' }),
      value: String(s.draft[name] ?? ''),
      placeholder: options.placeholder,
      spellcheck: 'false',
      autocomplete: options.type === 'password' ? 'new-password' : 'off',
      inputmode: options.inputMode,
      'aria-describedby': `error-${name}`,
      oninput: () => {
        typed = true;
        if (options.onInput) options.onInput(input.value);
        else (s.draft as unknown as Record<string, unknown>)[name] = input.value;
        changed();
      },
      onblur: () => {
        // Passing through a field is no mistake yet; Connect checks them all.
        if (!typed) return;
        s.touched.add(name);
        showErrorsAfterPress();
      },
      onkeydown: (event: KeyboardEvent) => {
        // In a box of lines, Enter starts another.
        if (event.key === 'Enter' && !options.rows) act.submit();
      },
    });
    return h(
      'div',
      `field${options.wide ? ' wide' : ''}`,
      h('label', { for: `field-${name}` }, label),
      input,
      options.hint ? h('div', 'hint', options.hint) : undefined,
      h('div', { class: 'error', id: `error-${name}`, 'data-error-for': name, hidden: true }),
    );
  }

  function more(used: DraftField[] | boolean, ...fields: Child[]): HTMLElement {
    const open = typeof used === 'boolean' ? used : used.some((name) => String(s.draft[name] ?? '').trim());
    return h(
      'details',
      { class: 'conn-more', ...(open ? { open: true } : {}) },
      h('summary', {}, 'More options'),
      ...fields,
    );
  }

  /** The AWS profile whose credentials sign requests, from ~/.aws; '' is the default credentials. */
  function profileField(
    label: string,
    hint: string,
    onChange?: (profile: FormProfile | undefined) => void,
  ): HTMLElement {
    return h(
      'div',
      'field',
      h('label', { for: 'field-profile' }, label),
      h(
        'select',
        {
          id: 'field-profile',
          onchange: (event: Event) => {
            s.draft.profile = (event.target as HTMLSelectElement).value;
            onChange?.(s.profiles.find((profile) => profile.name === s.draft.profile));
            changed();
          },
        },
        h('option', { value: '' }, 'Default credentials (environment, AWS_PROFILE, or default)'),
        ...s.profiles.map((profile) =>
          h(
            'option',
            { value: profile.name, ...(profile.name === s.draft.profile ? { selected: true } : {}) },
            profile.description ? `${profile.name} · ${profile.description}` : profile.name,
          ),
        ),
      ),
      h('div', 'hint', hint),
    );
  }

  function secretField(name: 'password' | 'apiKey' | 'appKey' | 'token', label: string, hint?: string): HTMLElement {
    const element = field(name, label, {
      type: 'password',
      placeholder: secretPlaceholder() || undefined,
      hint,
    });
    // A saved password can be dropped, such as for a server that no longer needs one; keys are always needed.
    if (name === 'password' && s.mode === 'edit' && s.secretSaved)
      element.append(
        h(
          'label',
          'check',
          h('input', {
            type: 'checkbox',
            id: 'field-forgetSecret',
            checked: s.draft.forgetSecret,
            onchange: (event: Event) => {
              s.draft.forgetSecret = (event.target as HTMLInputElement).checked;
              changed();
            },
          }),
          'Forget the saved password',
        ),
      );
    return element;
  }

  function choice<T extends string>(
    name: string,
    label: string,
    value: T,
    options: { value: T; label: string; hint?: string }[],
    onChange: (value: T) => void,
  ): HTMLElement {
    return h(
      'fieldset',
      'choice',
      h('legend', {}, label),
      h(
        'div',
        'segmented',
        ...options.map((option) =>
          h(
            'label',
            { class: `segment${option.value === value ? ' selected' : ''}`, title: option.hint },
            h('input', {
              type: 'radio',
              name,
              value: option.value,
              checked: option.value === value,
              onchange: () => onChange(option.value),
            }),
            option.label,
          ),
        ),
      ),
    );
  }

  return {
    result,
    keepsSecret,
    secretPlaceholder,
    changed,
    updateErrors,
    field,
    more,
    profileField,
    secretField,
    choice,
  };
}
