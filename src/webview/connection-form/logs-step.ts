import { ROLE_LABELS } from '../../core/connections/connection-form';
import { MAPPED_FIELDS } from '../../core/connections/connections';
import { connectionKind } from '../../core/connections/connection-types';
import { h, type Child } from './dom';
import type { FormContext } from './context';
/** Step 3: the log table, and the columns that hold the time, level, and message. */
export function createLogsStep(ctx: FormContext) {
  const { api, s, act } = ctx;
  const { logs, logsStep, nameStep, labelInput, logsHeading } = ctx.el;
  function renderLogs(): void {
    const kind = connectionKind(s.draft.type);
    const ready = s.test.state === 'ok';
    logsStep.classList.toggle('locked', !ready);
    nameStep.classList.toggle('locked', !ready);
    labelInput.disabled = !ready;
    const word = kind.container ?? 'table';
    logsHeading.textContent = kind.service ? 'Logs' : `Log ${word}`;
    if (kind.service) {
      logs.replaceChildren(
        h(
          'p',
          { className: 'hint' },
          ready ? `${kind.label} logs need no table. ${kind.fields ?? ''}`.trim() : 'Test the connection first.',
        ),
      );
      return;
    }
    if (!ready || s.test.state !== 'ok') {
      logs.replaceChildren(h('p', { className: 'hint' }, 'Test the connection to list its tables.'));
      return;
    }
    const query = s.draft.type === 'mongodb' ? 'queries' : 'SQL';
    const tables = s.test.tables ?? [];
    const required = kind.mappingRequired === true;
    const select = h(
      'select',
      {
        id: 'field-table',
        onchange: () => chooseTable(select.value === '\0none' ? null : select.value || undefined),
      },
      s.table === undefined
        ? h('option', { value: '', selected: true }, `Choose ${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}…`)
        : undefined,
      // A store that is only searched has nothing to run without its logs.
      required
        ? undefined
        : h(
            'option',
            { value: '\0none', ...(s.table === null ? { selected: true } : {}) },
            `None: only run ${query} you type`,
          ),
      ...tables.map((name) => h('option', { value: name, ...(name === s.table ? { selected: true } : {}) }, name)),
    );
    const children: Child[] = [
      h(
        'div',
        { className: 'field' },
        h(
          'label',
          { for: 'field-table' },
          h('span', {}, `Log ${word}`),
          required ? undefined : h('span', { className: 'required' }, ' optional'),
        ),
        select,
        h(
          'div',
          { className: 'hint' },
          required
            ? tables.length
              ? `Choose the data stream, index pattern, or index whose documents are log events, then the fields that hold their time, level, and message.`
              : `This cluster has no indices Logline can read.`
            : tables.length
              ? `The connection runs the ${query} you type. If a ${word} holds one ${kind.noun} per log event, choose it to also search and tail it like logs.`
              : `This database has no ${word}s Logline can read; it can still run the ${query} you type.`,
        ),
      ),
    ];
    if (s.table) {
      if (s.columnsState === 'loading') children.push(h('p', { className: 'hint' }, `Reading ${s.table}…`));
      else if (s.columnsState === 'failed') children.push(h('p', { className: 'error' }, s.columnsError));
      else if (s.columnsState === 'ready') children.push(mappingGrid(), act.preview());
    }
    logs.replaceChildren(...children.filter((child): child is Node => !!child && typeof child !== 'string'));
  }

  function chooseTable(next: string | null | undefined): void {
    s.table = next;
    s.columns = [];
    s.rows = [];
    s.previewError = '';
    s.mapping = {};
    s.columnsState = next ? 'loading' : 'idle';
    if (next) api.postMessage({ type: 'table', table: next });
    renderLogs();
    act.updateFooter();
  }

  function sampleOf(column: string | undefined): string {
    if (!column) return '';
    return s.rows.find((row) => row[column])?.[column] ?? '';
  }

  function mappingGrid(): HTMLElement {
    return h(
      'div',
      { className: 'mapping', role: 'group', 'aria-label': 'Which column holds what' },
      h(
        'p',
        { className: 'hint' },
        'Logline guessed these from the column names. Every other column becomes a searchable field.',
      ),
      ...MAPPED_FIELDS.map((role) => {
        const id = `map-${role}`;
        const select = h(
          'select',
          {
            id,
            onchange: () => {
              if (select.value) s.mapping[role] = select.value;
              else delete s.mapping[role];
              renderLogs();
              act.updateFooter();
              document.getElementById(id)?.focus();
            },
          },
          h(
            'option',
            { value: '', ...(!s.mapping[role] ? { selected: true } : {}) },
            role === 'timestamp' ? 'Choose the time column…' : 'None',
          ),
          ...s.columns.map((column) =>
            h(
              'option',
              { value: column.name, ...(column.name === s.mapping[role] ? { selected: true } : {}) },
              column.type ? `${column.name}  (${column.type})` : column.name,
            ),
          ),
        );
        return h(
          'div',
          { className: `mapping-row${role === 'timestamp' && !s.mapping.timestamp ? ' missing' : ''}` },
          h(
            'label',
            { for: id },
            ROLE_LABELS[role],
            role === 'timestamp' ? h('span', { className: 'required' }, ' required') : '',
          ),
          select,
          h('span', { className: 'sample', title: sampleOf(s.mapping[role]) }, sampleOf(s.mapping[role])),
        );
      }),
    );
  }

  return { renderLogs, chooseTable };
}
