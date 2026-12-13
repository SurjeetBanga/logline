import { CONNECTION_TYPES, draftUrl, emptyDraft } from '../../core/connections/connection-form';
import { type ConnectionType } from '../../core/connections/connections';
import { h } from './dom';
import { SERVER_TYPES, type FormContext } from './context';
/** Step 1: the type cards, and what choosing another type resets. */
export function createTypeStep(ctx: FormContext) {
  const { s, act } = ctx;
  const { types } = ctx.el;
  function renderTypes(): void {
    const group = (kind: 'logs' | 'ci' | 'database', caption: string) =>
      h(
        'div',
        `type-group ${kind === 'logs' ? 'service' : kind}`,
        h('div', 'type-caption', caption),
        h('div', 'type-grid', ...cards(kind)),
      );
    const captions = { logs: 'Log service', ci: 'CI system', database: 'Database to query' } as const;
    const only = s.mode === 'add' && !s.showAllTypes ? s.category : undefined;
    const shown = (['logs', 'ci', 'database'] as const).filter((kind) => !only || kind === only);
    types.replaceChildren(
      ...shown.map((kind) => group(kind, captions[kind])),
      ...(only
        ? [
            h(
              'button',
              {
                type: 'button',
                class: 'link-button show-all-types',
                onclick: () => {
                  s.showAllTypes = true;
                  renderTypes();
                },
              },
              'Show all types',
            ),
          ]
        : []),
    );
  }

  function cards(kind: 'logs' | 'ci' | 'database'): HTMLElement[] {
    return CONNECTION_TYPES.filter((entryType) => entryType.kind === kind).map((entryType) => {
      const selected = entryType.type === s.draft.type;
      return h(
        'label',
        {
          class: `type-card${selected ? ' selected' : ''}${s.mode === 'edit' && !selected ? ' disabled' : ''}`,
        },
        h('input', {
          type: 'radio',
          name: 'type',
          value: entryType.type,
          checked: selected,
          disabled: s.mode === 'edit' && !selected,
          onchange: () => chooseType(entryType.type),
        }),
        h('span', 'type-name', entryType.label),
        // What the store is shows from its i, on hover or focus, so the cards stay one line each.
        h(
          'button',
          {
            type: 'button',
            class: 'type-info',
            'aria-label': `About ${entryType.label}`,
            'aria-describedby': `type-about-${entryType.type}`,
            // Inside the card's label, a click would otherwise choose the type.
            onclick: (event: Event) => event.preventDefault(),
          },
          'i',
        ),
        h(
          'span',
          { class: 'type-description', id: `type-about-${entryType.type}`, role: 'tooltip' },
          entryType.description,
        ),
      );
    });
  }

  function chooseType(type: ConnectionType): void {
    if (type === s.draft.type) return;
    // What was typed for the server stays when switching between Postgres and MySQL.
    const keep = SERVER_TYPES.includes(type) && SERVER_TYPES.includes(s.draft.type);
    const next = emptyDraft(type);
    s.draft = keep
      ? {
          ...s.draft,
          type,
          port: s.draft.port === emptyDraft(s.draft.type).port ? next.port : s.draft.port,
        }
      : { ...next, label: s.labelEdited ? s.draft.label : '' };
    s.urlText = keep && s.entry === 'url' ? draftUrl(s.draft) : '';
    s.urlInvalid = false;
    s.outsideWorkspace = false;
    s.touched.clear();
    s.showErrors = false;
    // A running s.test stays running: its answer, for the old type, must not pass for a later s.test.
    if (s.test.state !== 'running') s.test = { state: 'idle' };
    s.table = undefined;
    renderTypes();
    act.renderDetails();
    act.changed();
  }

  return { renderTypes, chooseType };
}
