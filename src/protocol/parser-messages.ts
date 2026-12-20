import type { ParserPreview } from '../core/parser-preview';
import { normalizeParsers } from '../core/settings';
import type { ParserSetting } from '../core/text-parsers';

/** What the Parse lines like this… form asks of the editor. */
export type ParserRequest =
  /** How a rule reads its sample and the recent lines of the source it names. */
  | { type: 'parserPreview'; rule: ParserSetting; sample: string; serverId?: string }
  /** Add the rule to the workspace's `logline.parsers`, replacing one of the same name. */
  | { type: 'saveParser'; rule: ParserSetting }
  /** Open the form for a log statement's newest event, from Log doctor. */
  | { type: 'parserForSite'; siteId: string };

/** What the editor tells the form. */
export type ParserMessage =
  /** Open the form with a sample line from a source. */
  | { type: 'parserForm'; sample: string; serverId?: string; source?: string }
  | ({ type: 'parserPreview'; pattern: string } & ParserPreview)
  | { type: 'parserSaved'; ok: boolean; text: string };

const SAMPLE_LIMIT = 8192;

export function parseParserRequest(msg: Record<string, unknown>): ParserRequest | undefined {
  switch (msg.type) {
    case 'parserPreview':
    case 'saveParser': {
      const [rule] = normalizeParsers([msg.rule]);
      if (!rule || rule.name.length > 120 || rule.pattern.length > 4000) return undefined;
      if (msg.type === 'saveParser') return { type: msg.type, rule };
      const sample = typeof msg.sample === 'string' ? msg.sample.slice(0, SAMPLE_LIMIT) : '';
      const serverId = typeof msg.serverId === 'string' ? msg.serverId.slice(0, 4096) : undefined;
      return { type: msg.type, rule, sample, ...(serverId ? { serverId } : {}) };
    }
    case 'parserForSite':
      return typeof msg.siteId === 'string' && msg.siteId
        ? { type: msg.type, siteId: msg.siteId.slice(0, 4096) }
        : undefined;
  }
  return undefined;
}
