import type { AgentUse } from '../../protocol/overview';
import { shortCount } from '../counts';
import { dollars } from '../model-prices';
import { dayStart, PERIOD_TITLES, type UsageCalendar, type UsagePeriod, type UsageSpan } from './usage-ledger';

// What the Agents view shows of an agent's use over more than today: the line beside its name, and a bar for each
// day. Days come from the editor by name, as the page may run in another time zone than the agents did.

/** The bars of one agent over a period. */
export interface UseBars {
  /** What they show, for people who cannot see them. */
  label: string;
  days: UseBar[];
  /** The first day, such as `Dec 1`. */
  from: string;
  /** The day that took the most, such as `busiest Dec 16 ≈ $66`. */
  busiest: string;
}
export interface UseBar {
  /** Its height against the largest day of any agent shown, 0 to 1; 0 for a day without use. */
  share: number;
  /** `Sun, Dec 20 · ≈ $35 · 52.1M tok`, or `no use`. */
  tip: string;
}

/** The period to show: the one asked for while it is read, or else the month, or today alone. */
export function shownSpan(calendar: UsageCalendar | undefined, wanted: UsagePeriod): UsageSpan | undefined {
  const spans = calendar?.spans ?? [];
  return spans.find(({ period }) => period === wanted) ?? spans.find(({ period }) => period === 'month');
}

/** Every day from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  // By date alone, so no clock change makes a day come twice or not at all.
  for (let at = Date.parse(from); at <= Date.parse(to); at += 86_400_000)
    days.push(new Date(at).toISOString().slice(0, 10));
  return days;
}

const shortDay = (day: string, locale?: string) =>
  new Date(dayStart(day)).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
const longDay = (day: string, locale?: string) =>
  new Date(dayStart(day)).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });

/** A period's name: `7 days`, `This month`, or `Since Dec 5` when the month starts on a billing day. */
export function spanTitle({ period, from }: UsageSpan, locale?: string): string {
  return period === 'month' && !from.endsWith('-01') ? `Since ${shortDay(from, locale)}` : PERIOD_TITLES[period];
}
const spanWords = (span: UsageSpan, locale?: string) => {
  const title = spanTitle(span, locale);
  return title.charAt(0).toLowerCase() + title.slice(1);
};

const amount = (tokens: number, cost?: number) => (cost ? `≈ ${dollars(cost)}` : `${shortCount(tokens)} tok`);

/** An agent's use over a period longer than today, beside its name: `786M · this month · ≈ $522`. */
export function useLine(use: AgentUse, span: UsageSpan, locale?: string): string {
  const total = use.periods?.[span.period];
  // The period is left out until every file of it is read.
  if (!total) return `reading older files · ${Math.floor((use.reading ?? 0) * 100)}%`;
  const cost = total.cost ? [`≈ ${dollars(total.cost)}`] : [];
  return [shortCount(total.tokens), spanWords(span, locale), ...cost].join(' · ');
}

/**
 * A bar for each day of a period, for each agent that used something in it. All are drawn to one scale, so that heights
 * compare between agents: by cost, or by tokens when an agent has no cost to compare.
 */
export function useBars(
  agents: readonly { name: string; use: AgentUse }[],
  span: UsageSpan,
  today: string,
  locale?: string,
): Map<string, UseBars> {
  const used = agents.flatMap(({ name, use }) => {
    const total = use.periods?.[span.period];
    return total?.tokens ? [{ name, total, days: new Map(use.days?.map((day) => [day.day, day])) }] : [];
  });
  const byCost = used.every(({ total }) => total.cost);
  const names = daysBetween(span.from, today);
  const size = (day?: { tokens: number; cost?: number }) => (byCost ? day?.cost : day?.tokens) ?? 0;
  const largest = Math.max(...used.flatMap(({ days }) => names.map((name) => size(days.get(name)))));
  return new Map(
    used.map(({ name, total, days }) => {
      const top = names.reduce((best, day) => (size(days.get(day)) > size(days.get(best)) ? day : best));
      const most = days.get(top);
      return [
        name,
        {
          label: `${name}, ${byCost ? 'cost' : 'tokens'} per day, ${spanWords(span, locale)}, ${amount(total.tokens, byCost ? total.cost : 0)} in all`,
          from: shortDay(names[0], locale),
          busiest: `busiest ${shortDay(top, locale)} ${amount(most?.tokens ?? 0, byCost ? most?.cost : 0)}`,
          days: names.map((day) => {
            const spent = days.get(day);
            const words = spent?.tokens
              ? [...(spent.cost ? [`≈ ${dollars(spent.cost)}`] : []), `${shortCount(spent.tokens)} tok`]
              : ['no use'];
            return {
              share: largest > 0 ? size(spent) / largest : 0,
              tip: [longDay(day, locale), ...words].join(' · '),
            };
          }),
        },
      ];
    }),
  );
}
