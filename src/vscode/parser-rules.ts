import * as vscode from 'vscode';
import type { Ingestion } from '../capture/ingestion';
import { siteQuery, type LogSiteIndex } from '../core/code/log-sites';
import type { LogStore } from '../core/log-store';
import { previewParser, type ParserPreview } from '../core/parser-preview';
import type { LogEvent } from '../core/types';
import type { ParserSetting } from '../core/text-parsers';

/** The most recent lines a preview reads. */
const PREVIEW_LINES = 200;

/** What the Parse lines like this… form needs from the editor: previews, saving, and a statement's example line. */
export class ParserRules {
  constructor(private readonly host: { store: LogStore; ingestion: Ingestion; logSites: LogSiteIndex }) {}

  formatOf(event: LogEvent): string | undefined {
    return this.host.ingestion.formatOf(event);
  }

  /** How a rule reads its sample and the newest plain-text lines of a source, or of every source. */
  preview(rule: ParserSetting, sample: string, serverId?: string): ParserPreview {
    const { events } = this.host.store.page({ ...(serverId ? { serverId } : {}), full: true });
    const lines = events
      .filter((event) => !event.isJson && event.raw !== undefined)
      .slice(-PREVIEW_LINES)
      .map((event) => firstLine(event.raw!));
    return previewParser(rule, firstLine(sample), lines);
  }

  /**
   * Add the rule to the workspace's settings, or the user's without a workspace, in place of the first one of its
   * name. Every other entry stays as written, even one Logline cannot use yet, such as a rule still being written.
   */
  async save(rule: ParserSetting): Promise<{ ok: boolean; text: string }> {
    const config = vscode.workspace.getConfiguration('logline');
    const workspace = !!vscode.workspace.workspaceFolders?.length;
    const inspected = config.inspect<unknown>('parsers');
    const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
    // A workspace's list replaces the user's, so a workspace's first rule brings the user's rules with it.
    const brought = workspace && !Array.isArray(inspected?.workspaceValue) ? list(inspected?.globalValue) : [];
    const current = brought.length ? brought : list(workspace ? inspected?.workspaceValue : inspected?.globalValue);
    const at = current.findIndex(
      (existing) =>
        typeof existing === 'object' && existing !== null && (existing as { name?: unknown }).name === rule.name,
    );
    const replaced = at >= 0;
    const next = [...current];
    next.splice(replaced ? at : next.length, replaced ? 1 : 0, rule);
    try {
      await config.update(
        'parsers',
        next,
        workspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global,
      );
    } catch (error) {
      return { ok: false, text: `Could not save the rule: ${(error as Error).message}` };
    }
    const where = workspace ? 'workspace settings' : 'user settings';
    return {
      ok: true,
      text: `${replaced ? 'Updated' : 'Saved'} "${rule.name}" in your ${where}${brought.length ? ', with a copy of the rules in your user settings, which it would otherwise turn off here' : ''}. It reads lines captured from now on.`,
    };
  }

  /** The newest line a log statement wrote, and its source, for a rule that reads it. */
  forSite(siteId: string): { sample: string; serverId?: string; source?: string } | undefined {
    const site = this.host.logSites.find(siteId);
    if (!site) return undefined;
    const event = this.host.store.page({ query: siteQuery(site), full: true }).events.at(-1);
    if (!event?.raw) return undefined;
    return {
      sample: firstLine(event.raw),
      ...(event.serverId ? { serverId: event.serverId } : {}),
      ...(event.server ? { source: event.server } : {}),
    };
  }
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0].trim();
}
