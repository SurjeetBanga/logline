// The `logline.timezone` setting: `local`, `utc`, or an IANA time zone such as `America/New_York`.

/** The zone `Intl` takes for the setting, or none for the computer's own. */
export function zoneOption(setting: string): { timeZone?: string } {
  if (setting === 'utc') return { timeZone: 'UTC' };
  return setting && setting !== 'local' ? { timeZone: setting } : {};
}

/** The setting as Logline uses it: `local`, `utc`, or a zone `Intl` knows; else undefined. */
export function normalizeTimeZone(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'local' || lower === 'utc') return lower;
  if (!trimmed) return undefined;
  // Kept as written: ICU's canonical names are sometimes the older ones, such as Asia/Calcutta.
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return undefined;
  }
}

/** A time as `HH:MM:SS` in the zone the setting names. */
export function clockIn(ms: number, setting: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    ...zoneOption(setting),
  }).format(ms);
}

/** What names the zone after a time: nothing for the computer's own, else its short name, such as ` UTC` or ` EST`. */
export function zoneSuffix(ms: number, setting: string): string {
  if (!setting || setting === 'local') return '';
  if (setting === 'utc') return ' UTC';
  const part = new Intl.DateTimeFormat('en-US', { timeZone: setting, timeZoneName: 'short' })
    .formatToParts(ms)
    .find((item) => item.type === 'timeZoneName');
  return part ? ` ${part.value}` : ` ${setting}`;
}
