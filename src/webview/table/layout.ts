import type { Column } from './rows';

export function layoutColumnWidths(
  displayedColumns: Column[],
  columnElements: Map<string, HTMLTableColElement>,
  columnWidths: Record<string, number>,
  available: number,
  table: HTMLElement,
) {
  if (!columnElements.size) return;
  // The time and level start at the width they need, so the message has the rest.
  const defaults: Record<string, number> = {
    'base:time': 124,
    'base:since': 104,
    'base:level': 80,
    'base:source': 110,
  };
  const messageFloor = 300;
  // In a narrow panel the message gives way first, down to this, so times and levels stay whole.
  let messageMin = 140;
  const minWidth = 72;
  // The width a time (12 characters of the editor font) and a level need, with the cell padding.
  const floors: Record<string, number> = { 'base:time': 124, 'base:level': 80 };
  const floorFor = (key: string) => floors[key] ?? minWidth;
  const isExplicit = (key: string) => Number.isFinite(Number(columnWidths[key]));
  const widthFor = (key: string) => {
    const savedWidth = Number(columnWidths[key]);
    return Number.isFinite(savedWidth) ? Math.max(minWidth, Math.min(1600, savedWidth)) : defaults[key] || 160;
  };
  const fullOtherWidth = displayedColumns
    .filter((column) => column.key !== 'base:message')
    .reduce((sum, column) => sum + widthFor(column.key), 0);
  // Degrade gracefully in a narrow panel by collapsing the least essential
  // column (Source) instead of forcing horizontal scrolling.
  const sourceElement = columnElements.get('base:source');
  const collapseSource = Boolean(sourceElement) && available > 0 && fullOtherWidth + messageFloor > available;
  const collapsed = new Set(collapseSource ? ['base:source'] : []);
  // Then field columns, from the right, until the time, level, and a readable message fit.
  let needed = () => 0;
  if (available > 0) {
    // The time since the row before gives way with them, last.
    const fields = displayedColumns
      .filter((column) => !column.key.startsWith('base:') || column.key === 'base:since')
      .reverse();
    needed = () =>
      displayedColumns
        .filter((column) => column.key !== 'base:message' && !collapsed.has(column.key))
        .reduce((sum, column) => sum + (isExplicit(column.key) ? widthFor(column.key) : floorFor(column.key)), 0) +
      messageMin;
    for (const field of fields) {
      if (needed() <= available) break;
      collapsed.add(field.key);
    }
  }
  // Narrower still, such as a side bar: the level gives way to the message, since the row's edge already
  // marks errors and warnings, and the time keeps only its seconds.
  const compact =
    available > 0 && columnElements.has('base:level') && !isExplicit('base:level') && needed() > available;
  if (compact) {
    collapsed.add('base:level');
    floors['base:time'] = 72;
    messageMin = 120;
  }
  table.dataset.compact = String(compact);
  for (const [key, element] of columnElements)
    if (key === 'base:source' || key === 'base:level' || key === 'base:since' || !key.startsWith('base:'))
      element.style.visibility = collapsed.has(key) ? 'collapse' : '';
  const columns = displayedColumns.filter((column) => !collapsed.has(column.key));
  const explicitWidth = columns
    .filter((column) => isExplicit(column.key))
    .reduce((sum, column) => sum + widthFor(column.key), 0);
  // Columns without a manually-dragged width are free to shrink (down to the
  // same floor manual resizing enforces) so adding or removing columns keeps
  // everything fitting the panel instead of only the message column ever
  // reacting and the rest just forcing a horizontal scrollbar.
  const autoOthers = columns.filter((column) => column.key !== 'base:message' && !isExplicit(column.key));
  const autoOthersNatural = autoOthers.reduce((sum, column) => sum + widthFor(column.key), 0);
  const remaining = available > 0 ? available - explicitWidth : -Infinity;
  let messageWidth;
  let shrinkRatio = 1;
  if (isExplicit('base:message')) {
    messageWidth = widthFor('base:message');
  } else if (remaining >= messageFloor + autoOthersNatural) {
    messageWidth = remaining - autoOthersNatural;
  } else {
    const minTotal = autoOthers.reduce((sum, column) => sum + floorFor(column.key), 0);
    messageWidth = Math.max(messageMin, Math.min(messageFloor, remaining - minTotal));
    const remainingForOthers = remaining - messageWidth;
    shrinkRatio =
      remainingForOthers > minTotal && autoOthersNatural > minTotal
        ? (remainingForOthers - minTotal) / (autoOthersNatural - minTotal)
        : 0;
  }
  const widths = new Map<string, number>();
  let total = 0;
  for (const { key } of columns) {
    const width =
      key === 'base:message'
        ? messageWidth
        : isExplicit(key)
          ? widthFor(key)
          : Math.round(floorFor(key) + Math.max(0, widthFor(key) - floorFor(key)) * shrinkRatio);
    widths.set(key, width);
    total += width;
  }
  // A manually narrowed Message column used to leave an empty strip at the
  // right edge. Treat its saved width as a floor so the table always uses the
  // available panel width while retaining horizontal scrolling when needed.
  if (available > total && widths.has('base:message')) {
    widths.set('base:message', widths.get('base:message')! + available - total);
    total = available;
  }
  for (const [key, width] of widths) columnElements.get(key)!.style.width = `${width}px`;
  table.style.width = `${Math.max(total, available)}px`;
}
