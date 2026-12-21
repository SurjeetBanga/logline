import { shortCount } from '../counts';
import { dollars, pricesNote, tokensCost } from '../model-prices';
import type { ClaudeUsage } from './claude-usage';
import {
  callsText,
  hoverEnd,
  limitBars,
  percentText,
  PRICES_SETTINGS,
  progressBar,
  statusText,
  type AiUsageTooltipOptions,
  type AppUsage,
  type CodexUsage,
} from './codex-usage';
import { dayStart, periodStart, usagePeriods, type UsagePeriod, type UsageWindow } from './usage-ledger';

// AI usage over more than today: the status bar item's text, and a hover with a column for each period.

export interface PeriodOptions extends Omit<AiUsageTooltipOptions, 'copilot'> {
  window: UsageWindow;
  /** What the status bar item counts: `logline.aiUsage.statusBarPeriod`. */
  shows: 'today' | 'month';
  /** The tokens of Copilot's sessions active since a time, while agent sessions are read. */
  copilotSince?: (since: number) => { tokens: number } | undefined;
}

/** What one agent spent over a period: `tokens` is missing while its files are still being read. */
interface Cell {
  tokens?: number;
  cost: number;
}
interface Row {
  name: string;
  cells: Cell[];
  /** It bills by plan request, not by token. */
  plan?: boolean;
}

function usageRows(usage: CodexUsage, options: PeriodOptions): { periods: UsagePeriod[]; rows: Row[] } {
  const { window, costs, now } = options;
  const periods = usagePeriods(window.history);
  const read = (name: string, agent: CodexUsage | ClaudeUsage): Row => ({
    name,
    cells: periods.map((period) => {
      // Until older files are looked for, today is all there is.
      const total = agent.periods?.[period] ?? (period === 'today' ? agent : undefined);
      if (!total) return { cost: 0 };
      return { tokens: total.tokens, cost: costs?.show ? tokensCost(total.models ?? {}, costs.price).cost : 0 };
    }),
  });
  const rows: Row[] = [];
  if (options.codex) rows.push(read('Codex', usage));
  if (options.claude && options.claudeUsage) rows.push(read('Claude Code', options.claudeUsage));
  if (options.copilotSince)
    rows.push({
      name: 'Copilot',
      plan: true,
      cells: periods.map((period) => ({
        tokens: options.copilotSince!(dayStart(periodStart(period, now, window.monthStart)))?.tokens ?? 0,
        cost: 0,
      })),
    });
  // An agent that spent nothing has no row, though one still being read may turn out to have.
  return { periods, rows: rows.filter((row) => row.cells.some((cell) => cell.tokens !== 0)) };
}

/** What every agent spent over the period in column `index`, or nothing while one is still being read. */
function columnTotal(rows: readonly Row[], index: number): Required<Cell> | undefined {
  const sum = { tokens: 0, cost: 0 };
  for (const { cells } of rows) {
    const { tokens, cost } = cells[index];
    if (tokens === undefined) return undefined;
    sum.tokens += tokens;
    sum.cost += cost;
  }
  return sum;
}

/**
 * The status bar item's text for what the agents spent today, or this month once it is all read, such as
 * `1.0B tok  ≈ $684 this month`. The app's own calls are left out, as they are in the hover's total.
 */
export function periodStatusText(usage: CodexUsage, app: AppUsage, options: PeriodOptions): string {
  const { periods, rows } = usageRows(usage, options);
  const month = options.shows === 'month' ? columnTotal(rows, periods.indexOf('month')) : undefined;
  const total = month ?? columnTotal(rows, 0);
  return statusText(usage, app, total?.tokens ?? 0, total?.cost, month ? ' this month' : '');
}

/** Space between the columns, as VS Code draws a hover's table without any. */
const GAP = '&nbsp;'.repeat(4);
const TITLES: Record<UsagePeriod, string> = {
  today: 'Today',
  week: '7 days',
  month: 'This month',
  '30days': '30 days',
};

/** The hover: what each agent spent over each period, Codex's limits, the app's calls, and offers to read more. */
export function periodHover(usage: CodexUsage, app: AppUsage, options: PeriodOptions): string {
  const { window, costs, now, locale, timeZone } = options;
  const { periods, rows } = usageRows(usage, options);
  const totals = periods.map((_, index) => columnTotal(rows, index));
  const priced = rows.some((row) => row.cells.some((cell) => cell.cost > 0));
  const since = new Date(dayStart(periodStart('month', now, window.monthStart))).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    timeZone,
  });
  const title = (period: UsagePeriod) => {
    if (period !== 'month') return TITLES[period];
    return `${window.monthStart === 1 ? TITLES.month : `Since ${since}`}${options.shows === 'month' ? ' ●' : ''}`;
  };
  const tokensText = (tokens: number) => (tokens ? shortCount(tokens) : '–');
  const cell = ({ tokens, cost }: Cell, plan = false) => {
    if (tokens === undefined) return '…';
    if (!priced || !tokens) return tokensText(tokens);
    // Tokens of a model without a price still show.
    return plan ? 'plan' : cost > 0 ? `≈ ${dollars(cost)}` : `${shortCount(tokens)} tok`;
  };
  const row = (name: string, cells: readonly string[]) => `| ${[name, ...cells].join(' | ')} |`;

  const lines = ['**AI usage**'];
  if (usage.limits.length) lines.push(`Codex limits ${limitBars(usage, options)}`);
  if (rows.length) {
    const table = [
      row(
        '',
        periods.map((period) => `${GAP}${title(period)}`),
      ),
      `|:--|${periods.map(() => '--:|').join('')}`,
      ...rows.map(({ name, plan, cells }) =>
        row(
          name,
          cells.map((each) => cell(each, plan)),
        ),
      ),
      row(
        '**Total**',
        totals.map((total) => (total ? `**${cell(total)}**` : 'reading')),
      ),
    ];
    if (priced)
      table.push(
        row(
          'Tokens',
          totals.map((total) => (total ? tokensText(total.tokens) : '…')),
        ),
      );
    lines.push(table.join('\n'));
  }
  const reading = [usage.reading, options.claudeUsage?.reading].filter((share) => share !== undefined);
  if (reading.length) {
    const percent = Math.min(...reading) * 100;
    lines.push(`${progressBar(percent)} Reading older session files · ${percentText(percent)}`);
  }
  if (options.shows === 'month' && rows.length) lines.push(`● what the status bar shows · since ${since}`);
  const appCost = costs?.show && app.models ? tokensCost(app.models, costs.price).cost : 0;
  if (app.calls)
    lines.push(
      `This app · ${callsText(app.calls)} · ${shortCount(app.tokens)} tok${appCost > 0 ? `  ≈ ${dollars(appCost)}` : ''} since logs were cleared`,
    );
  if ((priced || appCost > 0) && costs)
    lines.push(
      `${pricesNote(costs)}, past days too. Plans such as Claude Max or ChatGPT Pro bill differently: this is what the same tokens would cost on the API. [Prices…](${PRICES_SETTINGS})`,
    );
  return [...lines, ...hoverEnd(usage, options)].join('\n\n');
}
