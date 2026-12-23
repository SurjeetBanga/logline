import type { Minute } from '../../core/connections/connection-activity';

/** Where a minute is across the line, and a count is up it, in the drawing's own 1000 by 100. */
const LAST = 59;
const TOP = 4;
const BOTTOM = 98;

/** A minute's place across the line, in percent. */
export const across = (index: number): number => (index / LAST) * 100;

export interface Line {
  /** The logs, as a smooth line broken where nothing was read, and the area under it. */
  line: string;
  area: string;
  /** The same over the minutes with errors. */
  errors: string;
  errorArea: string;
  /** The stretches never read, in percent across, and how far down their dotted line is. */
  gaps: { left: number; right: number; top: number }[];
  /** Minutes with errors that have none beside them, which a line cannot show. */
  lone: { left: number; top: number }[];
  /** The newest minute read. */
  end?: { left: number; top: number };
}

const fixed = (value: number) => value.toFixed(1);

/**
 * A connection's minutes as paths. The curve goes through every minute's count, bent towards its
 * neighbours', and never says more than was read: a stretch that was not is a gap.
 */
export function drawLine(minutes: readonly Minute[]): Line {
  const most = Math.max(1, ...minutes.map((minute) => minute?.[0] ?? 0));
  const x = (index: number) => across(index) * 10;
  const y = (count: number) => BOTTOM - (count / most) * (BOTTOM - TOP);
  const drawn: Line = { line: '', area: '', errors: '', errorArea: '', gaps: [], lone: [] };
  const runs: [first: number, last: number][] = [];
  minutes.forEach((minute, index) => {
    if (!minute) return;
    const run = runs.at(-1);
    if (run && run[1] === index - 1) run[1] = index;
    else runs.push([index, index]);
  });

  let from = 0;
  let level = 50;
  for (const [first, last] of runs) {
    if (first > from) drawn.gaps.push({ left: across(from), right: across(first), top: level });
    const at = (index: number) => y(minutes[Math.max(first, Math.min(last, index))]![0]);
    const curve = (index: number) => {
      const reach = 1000 / LAST / 3;
      const bend = (target: number, side: 1 | -1) =>
        Math.max(TOP, Math.min(BOTTOM, at(target) + (side * (at(target + 1) - at(target - 1))) / 6));
      return `C${fixed(x(index) + reach)} ${fixed(bend(index, 1))} ${fixed(x(index + 1) - reach)} ${fixed(bend(index + 1, -1))} ${fixed(x(index + 1))} ${fixed(at(index + 1))}`;
    };
    const start = `${fixed(x(first))} ${fixed(at(first))}`;
    let path = '';
    let red = -1;
    const closeRed = (index: number) => {
      if (red >= 0) drawn.errorArea += `L${fixed(x(index))} 100Z`;
      red = -1;
    };
    for (let index = first; index < last; index++) {
      const piece = curve(index);
      path += piece;
      if (minutes[index]![1] && minutes[index + 1]![1]) {
        if (red < 0) {
          red = index;
          drawn.errors += `M${fixed(x(index))} ${fixed(at(index))}`;
          drawn.errorArea += `M${fixed(x(index))} 100L${fixed(x(index))} ${fixed(at(index))}`;
        }
        drawn.errors += piece;
        drawn.errorArea += piece;
      } else closeRed(index);
    }
    closeRed(last);
    // One minute on its own is a dot: a line of no length with round ends.
    drawn.line += `M${start}${path || 'h.1'}`;
    if (path) drawn.area += `M${fixed(x(first))} 100L${start}${path}L${fixed(x(last))} 100Z`;
    from = last;
    level = at(last);
    drawn.end = { left: across(last), top: level };
  }
  if (from < LAST) drawn.gaps.push({ left: across(from), right: 100, top: level });

  minutes.forEach((minute, index) => {
    if (minute?.[1] && !minutes[index - 1]?.[1] && !minutes[index + 1]?.[1])
      drawn.lone.push({ left: across(index), top: y(minute[0]) });
  });
  return drawn;
}

/** The minute with the most errors, else the newest read; -1 when none was. */
export function worstMinute(minutes: readonly Minute[]): number {
  let worst = -1;
  minutes.forEach((minute, index) => {
    if (minute && (worst < 0 || minute[1] >= minutes[worst]![1])) worst = index;
  });
  return worst;
}
