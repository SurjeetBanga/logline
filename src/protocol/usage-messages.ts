// The Logs panel's own reports for usage counts: a failure in its script, a tab it showed, and something done in
// Analyze. Each carries only names and numbers checked here, never text from the panel.
import { MAX_POSITION, PANEL_ERROR_KINDS, type PanelErrorKind } from '../core/panel-errors';
import {
  ANALYZE_ACTIONS,
  isPanelView,
  VIEW_SOURCES,
  type AnalyzeAction,
  type PanelView,
  type ViewSource,
} from '../core/panel-usage';

export type UsageRequest =
  /** The panel's own script failed: the error's type, where in viewer.js, and the tab shown; never its message. */
  | { type: 'panelError'; kind?: PanelErrorKind; rejected?: boolean; line?: number; column?: number; view?: PanelView }
  /** The panel showed a tab, and how it came to. */
  | { type: 'viewOpened'; view: PanelView; from: ViewSource }
  /** Something done in Analyze, which the panel handles without asking the host. */
  | { type: 'panelAction'; action: AnalyzeAction };

/** A usage report from the panel, its values checked, or undefined when it is not one or names nothing known. */
export function parseUsageRequest(msg: Record<string, unknown>): UsageRequest | undefined {
  switch (msg.type) {
    case 'panelError': {
      const position = (key: string) =>
        Number.isInteger(msg[key]) && (msg[key] as number) >= 0 && (msg[key] as number) <= MAX_POSITION
          ? { [key]: msg[key] as number }
          : {};
      const kind = PANEL_ERROR_KINDS.find((item) => item === msg.kind);
      return {
        type: msg.type,
        ...(kind ? { kind } : {}),
        ...(typeof msg.rejected === 'boolean' ? { rejected: msg.rejected } : {}),
        ...position('line'),
        ...position('column'),
        ...(isPanelView(msg.view) ? { view: msg.view } : {}),
      };
    }
    case 'viewOpened': {
      const from = VIEW_SOURCES.find((item) => item === msg.from) ?? 'other';
      return isPanelView(msg.view) ? { type: msg.type, view: msg.view, from } : undefined;
    }
    case 'panelAction': {
      const action = ANALYZE_ACTIONS.find((item) => item === msg.action);
      return action ? { type: msg.type, action } : undefined;
    }
    default:
      return undefined;
  }
}
