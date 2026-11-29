import type { Elements } from './dom';
import { tabOf, type createViews, type TabName } from './views';

/** Which tab shows a view panel. */
const TAB_FOR_PANEL: Record<string, TabName> = {
  logsView: 'logs',
  analysisView: 'analysis',
  compareView: 'compare',
  tracesView: 'traces',
  metricsView: 'metrics',
  aiCallsView: 'aiCalls',
  doctorView: 'doctor',
  connectionView: 'connection',
};

/** Whether an element is shown: neither it nor anything around it is hidden. */
function shown(element: HTMLElement | null): boolean {
  for (let node = element; node; node = node.parentElement) if (node.hidden) return false;
  return Boolean(element);
}

/**
 * The guide's Show me: points at a control in the panel, first opening what holds it, such as its
 * menu or its tab.
 *
 * @param holders Panels that open on their own, such as a menu, each with what opens it.
 */
export function createReveal(
  elements: Pick<Elements, 'sourceRail'>,
  holders: [panel: HTMLElement, opener: { open(): void }][],
  views: ReturnType<typeof createViews>,
  canOpen: (tab: TabName) => boolean,
  openView: (tab: TabName) => void,
) {
  /** Open what holds a control, such as its menu or tab; false when it cannot be shown. */
  function bringIntoView(element: HTMLElement): boolean {
    const holder = holders.find(([panel]) => panel.contains(element));
    holder?.[1].open();
    const panel = element.closest<HTMLElement>('.view-panel');
    if (panel?.classList.contains('view-panel')) {
      const tab = TAB_FOR_PANEL[panel.id];
      if (!tab || !canOpen(tab)) return false;
      if (tabOf(views.active()) !== tab) openView(tab);
    } else if (
      (elements.sourceRail.contains(element) ||
        element.closest('.workspace-main') ||
        element.closest('.search-toolbar')) &&
      views.active() !== 'logs' &&
      views.active() !== 'analysis'
    )
      // The rail and the filter row show on Logs and Analyze.
      views.show('logs');
    return shown(element);
  }

  /** Point at a control for the guide, or at `fallback` while the control is hidden. */
  return function revealControl(target: string, fallback?: string): void {
    for (const id of [target, fallback]) {
      const element = id ? document.getElementById(id) : null;
      if (!element || !bringIntoView(element)) continue;
      element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      element.classList.add('reveal-pulse');
      setTimeout(() => element.classList.remove('reveal-pulse'), 1800);
      if (element.tabIndex >= 0) element.focus({ preventScroll: true });
      return;
    }
  };
}
