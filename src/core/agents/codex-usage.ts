import { shortCount } from '../counts';
import type { ClaudeUsage } from './claude-usage';
import type { CopilotToday } from './copilot-usage';
import { callTokens, summarizeGenAiCalls, type GenAiCall } from '../otel/gen-ai';
import { dollars, pricesNote, tokensCost, type Pricing, type PricedTokens } from '../model-prices';
import {
  dayBefore,
  dayKey,
  DayNames,
  LEDGER_DAYS,
  UsageLedger,
  type DayTotals,
  type PeriodTotals,
} from './usage-ledger';

/** One fact read from a Codex session file. Times are epoch milliseconds. */
export type CodexRecord =
  | { kind: 'tokens'; at: number; tokens: number; input?: number; cached?: number; output?: number }
  | { kind: 'model'; at: number; model: string }
  | { kind: 'limit'; at: number; window: string; minutes: number; usedPercent: number; resetsAt: number };

export interface CodexLimit {
  /** `5h`, `7d`, `30d`, and so on. */
  window: string;
  usedPercent: number;
  resetsAt: number;
  /** When Codex reported it. */
  asOf: number;
}
export interface CodexUsage {
  /** Tokens used today, or over the days asked for. */
  tokens: number;
  /** Limit windows that have not reset, shortest first. */
  limits: CodexLimit[];
  /** Those tokens by model, to price them. */
  models?: Record<string, Required<PricedTokens>>;
  /** What was spent over each period, once usage is read back further than today. */
  periods?: PeriodTotals;
  /** What was spent on each day, with the periods. */
  days?: DayTotals;
  /** The share of the older session files that is read, 0 to 1, until all of them are. */
  reading?: number;
}
export const NO_CODEX_USAGE: CodexUsage = { tokens: 0, limits: [] };

const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** `300` minutes is `5h`, `10080` is `7d`. */
export function windowLabel(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

/**
 * What a line of a Codex session file says: from a `token_count` line, the tokens of the last turn and the plan's
 * limits; from a `turn_context` line, the model the turns after it use.
 */
export function readCodexLine(line: string): CodexRecord[] {
  // Codex writes a line's type just after its time, so only the first type is read for a turn's context: most lines
  // are long replies and tool output, and a search through each of them would cost more than the rest of the read.
  const type = line.indexOf('"type":"');
  const turn = type !== -1 && line.startsWith('turn_context"', type + 8);
  if (!turn && !line.includes('"token_count"')) return [];
  let entry: Record<string, unknown> | undefined;
  try {
    entry = object(JSON.parse(line));
  } catch {
    return [];
  }
  const payload = object(entry?.payload);
  const at = typeof entry?.timestamp === 'string' ? Date.parse(entry.timestamp) || 0 : 0;
  if (turn && entry?.type === 'turn_context')
    return typeof payload?.model === 'string' && payload.model ? [{ kind: 'model', at, model: payload.model }] : [];
  if (payload?.type !== 'token_count') return [];
  const records: CodexRecord[] = [];
  const last = object(object(payload.info)?.last_token_usage);
  const tokens = last ? number(last.total_tokens) || number(last.input_tokens) + number(last.output_tokens) : 0;
  if (tokens && last) {
    // Cached input is part of the input Codex reports.
    const cached = Math.min(number(last.cached_input_tokens), number(last.input_tokens));
    records.push({
      kind: 'tokens',
      at,
      tokens,
      input: number(last.input_tokens) - cached,
      cached,
      output: number(last.output_tokens),
    });
  }
  const limits = object(payload.rate_limits);
  for (const name of ['primary', 'secondary']) {
    const window = object(limits?.[name]);
    const minutes = number(window?.window_minutes);
    if (!window || !minutes || typeof window.used_percent !== 'number' || !number(window.resets_at)) continue;
    records.push({
      kind: 'limit',
      at,
      window: windowLabel(minutes),
      minutes,
      usedPercent: window.used_percent,
      resetsAt: number(window.resets_at) * 1000,
    });
  }
  return records;
}

/** The start of the local day that holds `now`. */
export function startOfDay(now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Adds up what Codex's session files say: the tokens of each day, and the newest reading of each limit window. */
export class CodexUsageTally {
  private day = 0;
  /** Today, and the first day kept, as the ledger names them. */
  private today = '';
  private oldest = '';
  private readonly ledger = new UsageLedger();
  private readonly dayNames = new DayNames();
  /** The model each session file's turns use now. */
  private readonly model = new Map<string, string>();
  private readonly limits = new Map<string, CodexRecord & { kind: 'limit' }>();

  /** Count a record read from `source`, a session file. */
  add(record: CodexRecord, source: string, now: number): void {
    this.roll(now);
    if (record.kind === 'limit') {
      if ((this.limits.get(record.window)?.at ?? -1) <= record.at) this.limits.set(record.window, record);
    } else if (record.kind === 'model') this.model.set(source, record.model);
    else {
      const day = record.at >= this.day ? this.today : this.dayNames.of(record.at);
      if (day < this.oldest) return;
      if (record.input === undefined) this.ledger.add(source, day, record.tokens);
      else
        this.ledger.add(source, day, record.tokens, this.model.get(source), {
          input: record.input,
          output: record.output ?? 0,
          cacheRead: record.cached ?? 0,
        });
    }
  }

  /** Forget a session file that is no longer read. */
  forget(source: string): void {
    this.ledger.forget(source);
    this.model.delete(source);
  }

  /** What a session file spent on each day. */
  days(source: string, now: number): DayTotals {
    this.roll(now);
    return this.ledger.days(source);
  }

  /** Count a session file by the days saved for it. */
  restore(source: string, days: DayTotals, now: number): void {
    this.roll(now);
    this.ledger.restore(source, days, this.oldest);
  }

  /** The tokens from the day `from` on, today's by default, and the limits as they are now. */
  totals(now: number, from?: string): CodexUsage {
    this.roll(now);
    for (const [key, limit] of this.limits) if (limit.resetsAt <= now) this.limits.delete(key);
    const limits = [...this.limits.values()]
      .sort((a, b) => a.minutes - b.minutes)
      .map(({ window, usedPercent, resetsAt, at }) => ({ window, usedPercent, resetsAt, asOf: at }));
    const { tokens, models } = this.ledger.total(from ?? this.today);
    return { tokens, limits, models };
  }

  /** What was spent on each day kept. */
  byDay(now: number): DayTotals {
    this.roll(now);
    return this.ledger.byDay();
  }

  /** A new day begins its own count, and the oldest one kept is dropped; limits carry over until they reset. */
  private roll(now: number): void {
    const day = startOfDay(now);
    if (day === this.day) return;
    this.day = day;
    this.today = dayKey(now);
    this.oldest = dayBefore(now, LEDGER_DAYS - 1);
    this.ledger.prune(this.oldest);
  }
}

/** What the app being debugged did with LLMs, from the GenAI calls Logline retains. */
export interface AppUsage {
  calls: number;
  tokens: number;
  /** Its calls' tokens by model, to price them. */
  models?: Record<string, PricedTokens>;
}
export function appUsage(calls: readonly GenAiCall[]): AppUsage {
  const summary = summarizeGenAiCalls(calls, 0);
  const usage: AppUsage = { calls: summary.modelCalls, tokens: summary.inputTokens + summary.outputTokens };
  if (summary.models.length)
    usage.models = Object.fromEntries(summary.models.map((totals) => [totals.model, callTokens(totals)]));
  return usage;
}

/** What today's tokens of each agent and the app's calls cost, while costs are shown; each left out without a cost. */
export interface TodayCosts {
  codex?: number;
  claude?: number;
  app?: number;
  total?: number;
}

export function todayCosts(
  usage: CodexUsage,
  app: AppUsage,
  claude: ClaudeUsage | undefined,
  costs: Pricing | undefined,
): TodayCosts {
  if (!costs?.show) return {};
  const of = (models: Readonly<Record<string, PricedTokens>> | undefined) =>
    models ? tokensCost(models, costs.price).cost : 0;
  const found: TodayCosts = {};
  const codex = of(usage.models);
  const claudeCost = of(claude?.models);
  const appCost = app.calls ? of(app.models) : 0;
  if (codex > 0) found.codex = codex;
  if (claudeCost > 0) found.claude = claudeCost;
  if (appCost > 0) found.app = appCost;
  const total = codex + claudeCost + appCost;
  if (total > 0) found.total = total;
  return found;
}

/** `≈ $43` in the status bar: whole dollars once there are any. */
function shortCost(cost: number): string {
  return `≈ ${cost >= 1 ? `$${Math.round(cost).toLocaleString('en-US')}` : dollars(cost)}`;
}

/** The pie glyph for a percentage: `scripts/build-icons.mjs` draws one for every 5%. */
export function pieIcon(percent: number): string {
  const step = Math.round(Math.max(0, Math.min(100, percent)) / 5) * 5;
  // A pie is full only when the limit is reached, and empty only when nothing is used.
  const shown = step === 100 && percent < 100 ? 95 : step === 0 && percent > 0 ? 5 : step;
  return `$(logline-pie-${shown})`;
}
export const percentText = (percent: number) => `${Math.min(100, Math.floor(percent))}%`;

/** `████████░░` for 80%. */
export function progressBar(percent: number, width = 10): string {
  const filled = Math.round((Math.max(0, Math.min(100, percent)) / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

/** The limit that is most used. */
export const fullest = (limits: readonly CodexLimit[]) =>
  limits.reduce<CodexLimit | undefined>(
    (most, limit) => (most && most.usedPercent >= limit.usedPercent ? most : limit),
    undefined,
  );
export const callsText = (calls: number) => `${shortCount(calls)} call${calls === 1 ? '' : 's'}`;

const NO_CLAUDE: ClaudeUsage = { tokens: 0, cachedShare: 0 };
/** Opens the AI Usage settings, where prices, a discount, and showing costs are set. */
export const PRICES_SETTINGS = `command:workbench.action.openSettings?${encodeURIComponent(JSON.stringify(['logline.aiUsage']))}`;

/**
 * The status bar item's text: today's tokens across the agents, Codex, Claude Code, and Copilot, as the hover lists
 * them, then Codex's fullest plan limit when one is recorded, such as `64.2M tok  ◔ Codex 38%`. With neither, the
 * app's own LLM calls; with nothing, the icon alone.
 */
export function aiUsageText(
  usage: CodexUsage,
  app: AppUsage,
  claude: ClaudeUsage = NO_CLAUDE,
  copilot?: CopilotToday,
  cost?: number,
): string {
  return statusText(usage, app, usage.tokens + claude.tokens + (copilot?.tokens ?? 0), cost);
}

/** The item's text for these tokens and their cost, with what they cover after them when it is not today. */
export function statusText(usage: CodexUsage, app: AppUsage, tokens: number, cost?: number, covers = ''): string {
  const limit = fullest(usage.limits);
  const parts: string[] = [];
  if (tokens > 0) parts.push(`${shortCount(tokens)} tok${cost ? `  ${shortCost(cost)}` : ''}${covers}`);
  if (limit) parts.push(`${pieIcon(limit.usedPercent)} Codex ${percentText(limit.usedPercent)}`);
  if (!parts.length && app.calls) parts.push(callsText(app.calls));
  return parts.length ? `$(logline-mark) ${parts.join('  ')}` : '$(logline-mark)';
}

/** Which of the editor's status colours the item takes: a limit is nearly used, or used up. */
export function aiUsageSeverity(usage: CodexUsage): 'warning' | 'error' | undefined {
  const worst = Math.max(0, ...usage.limits.map((limit) => limit.usedPercent));
  return worst >= 100 ? 'error' : worst >= 80 ? 'warning' : undefined;
}

export interface AiUsageTooltipOptions {
  /** Whether Codex's session files are read; when not, reading them is offered. */
  codex: boolean;
  /** Whether Claude Code's session files are read for its tokens; when not, reading them is offered. */
  claude?: boolean;
  /** Claude Code's tokens of today, while they are read. */
  claudeUsage?: ClaudeUsage;
  /** What Copilot's sessions active today spent, while agent sessions are read and one was. */
  copilot?: CopilotToday;
  /** How costs are worked out, and whether they are shown. */
  costs?: Pricing;
  now: number;
  locale?: string;
  timeZone?: string;
}

/** `3:40 PM` today, `Thu` this week, `Nov 30` after that. */
export function resetText(resetsAt: number, options: AiUsageTooltipOptions): string {
  const { now, locale, timeZone } = options;
  const format = (parts: Intl.DateTimeFormatOptions) =>
    new Date(resetsAt).toLocaleString(locale, { ...parts, timeZone });
  if (
    resetsAt - now < 24 * 3600_000 &&
    format({ day: 'numeric' }) === new Date(now).toLocaleString(locale, { day: 'numeric', timeZone })
  )
    return format({ hour: 'numeric', minute: '2-digit' });
  return resetsAt - now < 6 * 24 * 3600_000 ? format({ weekday: 'short' }) : format({ month: 'short', day: 'numeric' });
}

function agoText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

const COLORS = { warning: 'editorWarning-foreground', error: 'editorError-foreground' };
/** Text in the editor's warning or error colour, which follows the theme. */
function colored(text: string, percent: number): string {
  const severity = percent >= 100 ? 'error' : percent >= 80 ? 'warning' : undefined;
  return severity ? `<span style="color:var(--vscode-${COLORS[severity]});">${text}</span>` : text;
}

/** Codex's plan limits, each with a bar, and when the fullest resets. */
export function limitBars(usage: CodexUsage, options: AiUsageTooltipOptions): string {
  const top = fullest(usage.limits);
  const windows = usage.limits.map((limit) => {
    const reset = limit === top ? ` until ${resetText(limit.resetsAt, options)}` : '';
    return colored(
      `${progressBar(limit.usedPercent)} ${limit.window} ${percentText(limit.usedPercent)}${reset}`,
      limit.usedPercent,
    );
  });
  return windows.join(' · ');
}

/** The hover's last lines: offers to read more, and how fresh the limits are. */
export function hoverEnd(usage: CodexUsage, options: AiUsageTooltipOptions): string[] {
  const lines: string[] = [];
  const offers = [
    ...(options.codex ? [] : ['[Codex usage](command:logline.enableCodexUsage)']),
    ...(options.claude === false ? ['[Claude Code usage](command:logline.enableClaudeUsage)'] : []),
  ];
  if (offers.length) lines.push(`Turn on ${offers.join(' · ')}  \nRead on this machine only. Nothing is sent.`);
  const newest = Math.max(0, ...usage.limits.map((limit) => limit.asOf));
  lines.push([...(newest ? [`Limits as of ${agoText(options.now - newest)}`] : []), 'Click for Agents'].join(' · '));
  return lines;
}

/** The item's hover: today's tokens of each agent, Codex's limits, the app's calls, and offers to read more. */
export function aiUsageTooltip(usage: CodexUsage, app: AppUsage, options: AiUsageTooltipOptions): string {
  const costs = todayCosts(usage, app, options.claudeUsage, options.costs);
  // A column of costs only once something has one; Copilot bills by plan request, not by token.
  const priced = costs.total !== undefined;
  const cost = (value: number | undefined, plan = false) =>
    priced ? ` ${plan ? 'plan' : value ? `≈ ${dollars(value)}` : ''} |` : '';
  const rows: string[] = [];
  const top = fullest(usage.limits);
  if (top || usage.tokens) {
    rows.push(
      `| Codex | ${limitBars(usage, options)} | ${usage.tokens ? `${shortCount(usage.tokens)} tok` : ''} |${cost(costs.codex)}`,
    );
  }
  const claude = options.claudeUsage;
  if (claude?.tokens) rows.push(`| Claude Code | | ${shortCount(claude.tokens)} tok |${cost(costs.claude)}`);
  const copilot = options.copilot;
  if (copilot) rows.push(`| Copilot | | ${shortCount(copilot.tokens)} tok |${cost(undefined, true)}`);
  if (app.calls) rows.push(`| This app | ${callsText(app.calls)} | ${shortCount(app.tokens)} tok |${cost(costs.app)}`);
  const lines = ['**AI usage today**'];
  if (rows.length)
    lines.push([priced ? '| | | | |' : '| | | |', priced ? '|:--|:--|--:|--:|' : '|:--|:--|--:|', ...rows].join('\n'));
  if (priced && options.costs)
    lines.push(
      `**Today ≈ ${dollars(costs.total!)}**  \n${pricesNote(options.costs)}. Plans such as Claude Max or ChatGPT Pro bill differently: this is what the same tokens would cost on the API. [Prices…](${PRICES_SETTINGS})`,
    );
  return [...lines, ...hoverEnd(usage, options)].join('\n\n');
}
