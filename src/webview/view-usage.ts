import type { PanelOnlyAction, ViewSource } from '../core/panel-usage';
import type { WebviewApi } from './types';
import type { ViewName } from './views';

/**
 * Tells the host, for usage counts, which tab the panel shows and how it came to. Code that knows why a tab opens,
 * such as its tab or the search box's chart button, opens it inside `via`; the innermost reason wins, and a tab
 * opened any other way counts as `other`. The Logs tab, where the panel starts and comes back to, is not counted.
 * `used` tells it of something done that only the panel sees, such as pinning a row.
 */
export function createViewUsage(api: WebviewApi) {
  let source: ViewSource | undefined;
  return {
    via<T>(from: ViewSource, open: () => T): T {
      const outer = source;
      source = from;
      try {
        return open();
      } finally {
        source = outer;
      }
    },
    shown(view: ViewName): void {
      if (view !== 'logs') api.postMessage({ type: 'viewOpened', view, from: source ?? 'other' });
    },
    used(action: PanelOnlyAction): void {
      api.postMessage({ type: 'panelAction', action });
    },
  };
}
