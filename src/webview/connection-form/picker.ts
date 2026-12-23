import { draftFromAddress } from '../../core/connections/connection-address';
import {
  CONNECTION_TYPES,
  draftUrl,
  emptyDraft,
  type ConnectionCategory,
} from '../../core/connections/connection-form';
import { type ConnectionType } from '../../core/connections/connections';
import { h } from './dom';
import { SERVER_TYPES, type FormContext } from './context';

const GROUPS: [ConnectionCategory, string][] = [
  ['logs', 'Services'],
  ['database', 'Databases'],
  ['ci', 'CI'],
];

/** Which store to connect: every one Logline reads, found by name or by pasting its address. */
export function createPicker(ctx: FormContext) {
  const { s, act } = ctx;
  const { picker } = ctx.el;
  const list = h('div', 'conn-stores');
  const input = h('input', {
    type: 'text',
    class: 'conn-find',
    'aria-label': 'Find a store, or paste its address',
    placeholder: 'Where are your logs?',
    spellcheck: 'false',
    autocomplete: 'off',
    oninput: () => renderPicker(),
    onkeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter') list.querySelector<HTMLElement>('button')?.click();
    },
  });
  picker.replaceChildren(input, list);

  function renderPicker(): void {
    const typed = input.value.trim().toLowerCase();
    const address = draftFromAddress(input.value);
    const matches = (type: ConnectionType, label: string, description: string) =>
      address ? type === address.type : !typed || `${label} ${description}`.toLowerCase().includes(typed);
    const groups = GROUPS.flatMap(([kind, name]) => {
      const stores = CONNECTION_TYPES.filter(
        (store) =>
          store.kind === kind &&
          // A kind chosen in the Add logs menu shows alone until something is typed.
          (typed || !s.category || s.category === kind) &&
          matches(store.type, store.label, store.description),
      );
      return stores.length
        ? [
            h(
              'div',
              {},
              h('h2', {}, name),
              ...stores.map(({ type, label, description }) =>
                h('button', { type: 'button', title: description, onclick: () => choose(type) }, label),
              ),
            ),
          ]
        : [];
    });
    list.replaceChildren(
      ...(groups.length ? groups : [h('p', 'conn-dim', 'No store by that name. Try its address.')]),
      ...(s.category && !typed
        ? [
            h(
              'button',
              {
                type: 'button',
                class: 'conn-all',
                onclick: () => {
                  s.category = undefined;
                  renderPicker();
                },
              },
              'Show every store',
            ),
          ]
        : []),
    );
  }

  /** The store to connect, with what a pasted address says of it filled in. */
  function choose(type: ConnectionType): void {
    const pasted = draftFromAddress(input.value);
    s.draft = pasted?.type === type ? pasted : emptyDraft(type);
    s.entry = 'url';
    // What was pasted stays in view when it was not a whole address yet, without its password.
    s.urlText = SERVER_TYPES.includes(type) ? draftUrl(s.draft) : '';
    s.phase = 'connect';
    picker.hidden = true;
    act.renderDetails();
    act.changed();
    // Choosing is not typing: nothing is lost by leaving yet.
    s.typed = false;
    act.focus();
  }

  return { renderPicker, focusPicker: () => input.focus() };
}
