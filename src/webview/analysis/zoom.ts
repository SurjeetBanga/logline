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
  bar.hidden = true;
  bar.append(trail, back, reset);

  function draw() {
    const held = bar.contains(document.activeElement);
    trail.textContent = ['All', ...stack.map(label)].join(' › ');
    bar.hidden = !stack.length;
    if (held && !stack.length) fallback()?.focus();
    changed();
  }

  /** Zooms into a window, and puts focus on Back so Escape and Enter come back out. */
  function push(window: TimeWindow) {
    stack.push(window);
    draw();
    back.focus();
  }

  /** Back one window; false when Analyze was not zoomed. */
  function pop() {
    if (!stack.pop()) return false;
    draw();
    return true;
  }

  scope.listen(back, 'click', pop);
  scope.listen(reset, 'click', () => {
    stack.length = 0;
    draw();
  });

  /** Escape goes back one window, unless a menu, the crosshair or a field took it first. */
  function key(event: KeyboardEvent) {
    if (event.key !== 'Escape' || (event.target as HTMLElement).tagName === 'INPUT') return;
    if (pop()) event.preventDefault();
  }

  return { push, key, top: () => stack.at(-1) };
}
