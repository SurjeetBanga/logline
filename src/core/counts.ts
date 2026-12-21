// How the panel and the editor say a count or an age in few characters.

/** `1 event`, `1,204 events`: the count as the locale writes it, with the word singular or plural. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/** `128`, `1.2k`, `48k`, `3.9M`: a count short enough for a status bar or a narrow column. */
export function shortCount(n: number): string {
  if (n < 999.5) return String(Math.round(n));
  if (n < 9_950) return `${(n / 1000).toFixed(1)}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  if (n < 999.5e6) return `${(n / 1e6).toFixed(n < 99.95e6 ? 1 : 0)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}

/** How long from `from` to `to`, coarsely and never negative: now, 5m, 2h, 3d. */
export function ageText(from: number, to: number): string {
  const ms = Math.max(0, to - from);
  if (ms < 60_000) return 'now';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
  return `${Math.floor(ms / 86_400_000)}d`;
}
