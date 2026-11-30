import { ROLE_LABELS } from '../../core/connections/connection-form';
import { type MappedField } from '../../core/connections/connections';
import { h } from './dom';
import type { FormContext } from './context';
/** The first rows of the chosen table, with the mapped columns marked. */
export function createPreview(ctx: FormContext) {
  const { s } = ctx;

  function preview(): HTMLElement {
    if (s.previewError) return h('p', 'hint', `Could not preview ${s.table}: ${s.previewError}`);
    if (!s.rows.length) return h('p', 'hint', `${s.table} is empty, so there is nothing to preview yet.`);
    const roleOf = new Map(Object.entries(s.mapping).map(([role, column]) => [column, role as MappedField]));
    const names = s.columns.length ? s.columns.map((column) => column.name) : Object.keys(s.rows[0]);
    return h(
      'div',
      'preview',
      h('div', 'preview-title', `First ${s.rows.length} ${s.rows.length === 1 ? 'row' : 'rows'} of ${s.table}`),
      h(
        'div',
        { class: 'preview-scroll', tabindex: '0' },
        h(
          'table',
          {},
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ...names.map((name) => {
                const role = roleOf.get(name);
                return h(
                  'th',
                  role ? 'mapped' : undefined,
                  name,
                  role ? h('span', 'role', ROLE_LABELS[role]) : undefined,
                );
              }),
            ),
          ),
          h(
            'tbody',
            {},
            ...s.rows.map((row) =>
              h(
                'tr',
                {},
                ...names.map((name) =>
                  h('td', { class: roleOf.has(name) ? 'mapped' : undefined, title: row[name] ?? '' }, row[name] ?? ''),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  return { preview };
}
