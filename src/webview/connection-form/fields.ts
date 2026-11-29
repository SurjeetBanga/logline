import {
  draftSecretKey,
  readDraft,
  suggestedLabel,
  type DraftField,
  type FormProfile,
} from '../../core/connections/connection-form';
import { h } from './dom';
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
    return keepsSecret() ? 'Saved · leave empty to keep' : '';
  }

  /** The s.draft changed: a good s.test no longer covers it, so the later steps wait for a new one. */
  function changed(field?: DraftField): void {
    if (field) s.touched.add(field);
    if (s.test.state === 'ok' || s.test.state === 'failed') s.test = { state: 'stale' };
    if (!s.labelEdited) {
      s.draft.label = suggestedLabel(s.draft);
      labelInput.value = s.draft.label;
    }
    s.saveError = '';
    const placeholder = secretPlaceholder();
    for (const name of ['password', 'apiKey', 'appKey', 'token'])
      details.querySelector(`#field-${name}`)?.setAttribute('placeholder', placeholder);
    updateErrors();
    act.updateTest();
    act.renderLogs();
    act.updateFooter();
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

  function field(name: DraftField, label: string, options: FieldOptions = {}): HTMLElement {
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
        if (options.onInput) options.onInput(input.value);
        else (s.draft as unknown as Record<string, unknown>)[name] = input.value;
        changed();
      },
      onblur: () => {
        s.touched.add(name);
        updateErrors();
      },
      onkeydown: (event: KeyboardEvent) => {
        // In a box of lines, Enter starts another.
        if (event.key === 'Enter' && !options.rows) act.runTest();
      },
    });
    return h(
      'div',
      { className: `field${options.wide ? ' wide' : ''}` },
      h('label', { for: `field-${name}` }, label),
      input,
      options.hint ? h('div', { className: 'hint' }, options.hint) : undefined,
      h('div', { className: 'error', id: `error-${name}`, 'data-error-for': name, hidden: true }),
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
      { className: 'field' },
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
      h('div', { className: 'hint' }, hint),
    );
  }

  function secretField(name: 'password' | 'apiKey' | 'appKey' | 'token', label: string, hint?: string): HTMLElement {
    const element = field(name, label, {
      type: 'password',
      placeholder: secretPlaceholder() || undefined,
      hint: hint ?? 'Kept in VS Code secret storage, never in settings.',
    });
    // A saved password can be dropped, such as for a server that no longer needs one; keys are always needed.
    if (name === 'password' && s.mode === 'edit' && s.secretSaved)
      element.append(
        h(
          'label',
          { className: 'check' },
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
      { className: 'choice' },
      h('legend', {}, label),
      h(
        'div',
        { className: 'segmented' },
        ...options.map((option) =>
          h(
            'label',
            { className: `segment${option.value === value ? ' selected' : ''}`, title: option.hint },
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

  return { result, keepsSecret, secretPlaceholder, changed, updateErrors, field, profileField, secretField, choice };
}
