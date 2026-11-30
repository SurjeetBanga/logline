/** A section's rows as a table: the heading of each column, then one array of cells for each row. */
export interface Table {
  head: string[];
  rows: (string | number)[][];
}

/** A time as ISO text, or nothing when there is none. */
export const iso = (ms?: number) => (ms === undefined ? '' : new Date(ms).toISOString());

/** A Markdown table. Pipes, backslashes and line breaks in a cell would break the row, so they are escaped or flattened. */
export function toMarkdown({ head, rows }: Table): string {
  const cell = (value: string | number) =>
    String(value)
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\s*[\r\n]+\s*/g, ' ');
  const line = (cells: (string | number)[]) => `| ${cells.map(cell).join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

/** CSV with every cell that needs it quoted. Text that a spreadsheet would run as a formula gets a leading quote mark. */
export function toCsv({ head, rows }: Table): string {
  const cell = (value: string | number) => {
    const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [head, ...rows].map((cells) => cells.map(cell).join(',')).join('\n');
}

/** The summary tiles and the busiest error groups, as Markdown to paste into a ticket or a chat. */
export function summaryMarkdown(tiles: string[][], groups: (string | number)[][]): string {
  const lines = tiles.map(([label, value, detail]) => `- **${label}:** ${value}${detail ? ` (${detail})` : ''}`);
  if (!groups.length) return lines.join('\n');
  return [
    ...lines,
    '',
    '**Top error groups**',
    '',
    toMarkdown({ head: ['Count', 'Error', 'Where'], rows: groups }),
  ].join('\n');
}
