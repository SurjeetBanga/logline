import { create } from '../dom';
import type { EventScope } from '../event-scope';

/** A stretch of time Analyze is zoomed into. */
export interface TimeWindow {
  from: number;
  to: number;
}

/**
 * The windows Analyze is zoomed into, each one inside the one before; the analysis covers the last. The bar above
 * the charts names them in a breadcrumb, `All › 10:42–10:47`, with Back, which Escape also presses, and Reset.
 * It also names a window being compared with the rest of the logs, until Stop comparing or a zoom ends it.
 * They are not saved: a reloaded panel shows all its logs again.
 */
export function createZoom(
  scope: EventScope,
  bar: HTMLElement,
  /** How the breadcrumb names a window. */
  label: (window: TimeWindow) => string,
  /** Analyze again, for the window now on top. */
  changed: () => void,
  /** Where focus goes when Back leaves no window, and the bar is hidden. */
  fallback: () => HTMLElement | null | undefined,
) {
  const stack: TimeWindow[] = [];
  const trail = create('span', 'zoom-trail');
  const back = create('button', '', 'Back');
  const reset = create('button', '', 'Reset');
  const stop = create('button', '', 'Stop comparing');
  /** The window contrasted with the rest of the logs, rather than the errors. */
  let compared: TimeWindow | undefined;
  bar.hidden = true;
  bar.append(trail, back, reset, stop);

  /** Draws the bar, and analyzes again. */
  function draw() {
    const focused = document.activeElement as HTMLElement | null;
    const held = bar.contains(focused);
    trail.textContent = `${['All', ...stack.map(label)].join(' › ')}${compared ? ` · comparing ${label(compared)} with the rest` : ''}`;
    back.hidden = reset.hidden = !stack.length;
    stop.hidden = !compared;
    bar.hidden = !stack.length && !compared;
    // A button hidden while it has focus would leave focus nowhere.
    if (held && (bar.hidden || focused!.hidden)) (bar.hidden ? fallback() : stack.length ? back : stop)?.focus();
    changed();
  }

  /** Contrasts a window with the rest of the logs, or the errors again with none. */
  function compare(window?: TimeWindow) {
    if (!window && !compared) return;
    compared = window;
    draw();
  }

  /** Zooms into a window, and puts focus on Back so Escape and Enter come back out. */
  function push(window: TimeWindow) {
    stack.push(window);
    compared = undefined;
    draw();
    back.focus();
  }

  /** Back one window; false when Analyze was not zoomed. */
  function pop() {
    if (!stack.pop()) return false;
    compared = undefined;
    draw();
    return true;
  }

  scope.listen(back, 'click', pop);
  scope.listen(reset, 'click', () => {
    stack.length = 0;
    compared = undefined;
    draw();
  });
  scope.listen(stop, 'click', () => compare());

  /** Escape stops comparing, or goes back one window, unless a menu, the crosshair or a field took it first. */
  function key(event: KeyboardEvent) {
    if (event.key !== 'Escape' || (event.target as HTMLElement).tagName === 'INPUT') return;
    if (compared) compare();
    else if (!pop()) return;
    event.preventDefault();
  }

  return { push, key, compare, top: () => stack.at(-1), compared: () => compared };
}
