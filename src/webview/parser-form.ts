import type { ParserPreview } from '../core/parser-preview';
import { suggestPattern } from '../core/parser-suggest';
import type { ParserSetting } from '../core/text-parsers';
import type { EventScope } from './event-scope';
import type { WebviewApi } from './types';
import { create } from './dom';

export interface ParserFormElements {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  cancel: HTMLButtonElement;
  name: HTMLInputElement;
  source: HTMLSelectElement;
  sample: HTMLElement;
  pattern: HTMLTextAreaElement;
  problem: HTMLElement;
  timeFormat: HTMLInputElement;
  levels: HTMLInputElement;
  count: HTMLElement;
  preview: HTMLElement;
  status: HTMLElement;
  save: HTMLButtonElement;
}

/** Where the form was opened for: a sample line, and the source it came from. */
export interface ParserFormOpen {
  sample: string;
  serverId?: string;
  /** The source's name, which the rule applies to by default. */
  source?: string;
}

// How long typing may pause before the editor is asked for a preview.
const PREVIEW_DELAY_MS = 200;
// Groups take these colors in turn, in the sample and the preview's headings alike.
const GROUP_COLORS = 6;

/** `error: E, ERR; warn: W` as the setting's `levels`. */
export function parseLevelWords(text: string): Record<string, string[]> | undefined {
  const levels: Record<string, string[]> = {};
  for (const part of text.split(';')) {
    const [level, words = ''] = part.split(':');
    const name = level.trim().toLowerCase();
    const list = words
      .split(',')
      .map((word) => word.trim())
      .filter(Boolean);
    if (name && list.length) levels[name] = list;
  }
  return Object.keys(levels).length ? levels : undefined;
}

/**
 * Parse lines like this…, as a dialog in the Logs panel: a parsing rule for a sample line, with the sample's
 * groups marked and the source's recent lines read by it as it is typed, saved to `logline.parsers`.
 */
export function createParserForm(elements: ParserFormElements, api: WebviewApi, scope: EventScope) {
  let opened: ParserFormOpen | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;
  scope.track(() => clearTimeout(timer));

  function rule(): ParserSetting | undefined {
    const name = elements.name.value.trim();
    const pattern = elements.pattern.value.trim();
    if (!name || !pattern) return undefined;
    const levels = parseLevelWords(elements.levels.value);
    return {
      name,
      pattern,
      ...(elements.source.value ? { source: elements.source.value } : {}),
      ...(elements.timeFormat.value.trim() ? { timeFormat: elements.timeFormat.value.trim() } : {}),
      ...(levels ? { levels } : {}),
    };
  }

  /** Ask the editor how the rule reads the sample and the source's lines, once typing pauses. */
  function changed(): void {
    elements.save.disabled = !rule() || saving;
    elements.status.textContent = '';
    clearTimeout(timer);
    timer = setTimeout(requestPreview, PREVIEW_DELAY_MS);
  }

  function requestPreview(): void {
    const next = rule();
    if (!next || !opened) return;
    api.postMessage({
      type: 'parserPreview',
      rule: next,
      sample: opened.sample,
      ...(elements.source.value && opened.serverId ? { serverId: opened.serverId } : {}),
    });
  }

  for (const input of [elements.name, elements.pattern, elements.timeFormat, elements.levels])
    scope.listen(input, 'input', changed);
  scope.listen(elements.source, 'change', changed);
  scope.click(elements.cancel, () => elements.dialog.close());
  scope.listen(elements.form, 'submit', (event) => {
    event.preventDefault();
    const next = rule();
    if (!next || saving) return;
    saving = true;
    elements.save.disabled = true;
    elements.status.textContent = 'Saving…';
    api.postMessage({ type: 'saveParser', rule: next });
  });

  function open(request: ParserFormOpen): void {
    opened = request;
    saving = false;
    elements.cancel.textContent = 'Cancel';
    // A command can be a source's name, longer than a rule's may be.
    elements.name.value = request.source ? `${request.source.slice(0, 100)} lines` : 'My log format';
    const option = (value: string, label: string) => {
      const item = create('option', '', label);
      item.value = value;
      return item;
    };
    elements.source.replaceChildren(
      ...(request.source ? [option(request.source, `This source (${request.source})`)] : []),
      option('', 'All sources'),
    );
    elements.source.value = request.source ?? '';
    elements.pattern.value = suggestPattern(request.sample);
    elements.timeFormat.value = '';
    elements.levels.value = '';
    elements.status.textContent = '';
    elements.problem.hidden = true;
    renderSample([]);
    elements.count.textContent = '';
    elements.preview.replaceChildren();
    elements.save.disabled = !rule();
    if (!elements.dialog.open) elements.dialog.showModal?.();
    elements.pattern.focus?.();
    requestPreview();
  }

  /** The sample line with each named group marked in its color and labeled with its name. */
  function renderSample(groups: ParserPreview['groups'], names: string[] = []): void {
    const text = opened?.sample ?? '';
    const parts: Node[] = [];
    let at = 0;
    for (const group of groups) {
      if (group.start < at) continue;
      if (group.start > at) parts.push(document.createTextNode(text.slice(at, group.start)));
      const mark = create('mark', `parser-group group-${names.indexOf(group.name) % GROUP_COLORS}`);
      mark.title = group.name;
      mark.dataset.group = group.name;
      mark.textContent = text.slice(group.start, group.end);
      parts.push(mark);
      at = group.end;
    }
    if (at < text.length) parts.push(document.createTextNode(text.slice(at)));
    elements.sample.replaceChildren(...parts);
  }

  /** How the rule read the sample and the recent lines, unless the pattern changed since it was asked. */
  function receivePreview(preview: ParserPreview & { pattern: string }): void {
    if (!opened || preview.pattern !== elements.pattern.value.trim()) return;
    elements.problem.hidden = !preview.problem;
    elements.problem.textContent = preview.problem ?? '';
    renderSample(preview.groups, preview.names);
    elements.count.textContent = preview.problem
      ? ''
      : preview.total
        ? `Matches ${preview.matched.toLocaleString()} of ${preview.total.toLocaleString()} recent lines${preview.groups.length ? '' : '. It does not match the sample line.'}`
        : preview.groups.length
          ? 'Matches the sample line. The source has no other plain-text lines yet.'
          : 'It does not match the sample line.';
    if (preview.problem || !preview.rows.length) {
      elements.preview.replaceChildren();
      return;
    }
    const table = create('table', 'parser-table');
    const head = create('tr');
    for (const [index, name] of preview.names.entries()) {
      const th = create('th', `group-${index % GROUP_COLORS}`, name);
      th.scope = 'col';
      head.append(th);
    }
    const body = create('tbody');
    for (const row of preview.rows) {
      const tr = create('tr', row.matched ? '' : 'parser-unmatched');
      if (!row.matched) {
        const cell = create('td', '', row.text);
        cell.colSpan = Math.max(1, preview.names.length);
        cell.title = 'Not matched';
        tr.append(cell);
      } else
        for (const name of preview.names) {
          const value = row.values[name];
          tr.append(
            create(
              'td',
              '',
              value === undefined
                ? ''
                : name === 'time' && typeof value === 'number'
                  ? new Date(value).toLocaleString()
                  : String(value),
            ),
          );
        }
      body.append(tr);
    }
    const thead = create('thead');
    thead.append(head);
    table.append(thead, body);
    elements.preview.replaceChildren(table);
  }

  function receiveSaved(result: { ok: boolean; text: string }): void {
    saving = false;
    elements.status.textContent = result.text;
    elements.save.disabled = !rule();
    if (result.ok) elements.cancel.textContent = 'Close';
  }

  return { open, receivePreview, receiveSaved };
}
