import { shortCount } from './agent-panel';

/** Where an error handed to an agent stands, as the Overview, the fix banner, and the AI tab say it. */
export interface FixProgress {
  phase: 'handed' | 'changed' | 'checking' | 'fixed' | 'failing';
  /** Files saved since it was handed over. */
  files: number;
  /** The source the error came from. */
  source: string;
  /** Logline runs the source again once the changes settle. */
  rerun?: boolean;
  events?: number;
  errors?: number;
  occurrences?: number;
}

const plural = (count: number, one: string) => `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;

/** What a fix is doing now, or what the run after the change showed, in one line. */
export function fixLine(fix: FixProgress): string {
  switch (fix.phase) {
    case 'handed':
      return 'waiting for changes';
    case 'changed':
      return `${plural(fix.files, 'file')} changed · ${fix.rerun ? `rerunning ${fix.source} soon` : `waiting for ${fix.source} to run`}`;
    case 'checking':
      return `${plural(fix.files, 'file')} changed · checking ${fix.source}…`;
    case 'fixed':
      return `not seen in ${plural(fix.events ?? 0, 'event')}${fix.errors ? `, ${plural(fix.errors, 'other error')}` : ', no other errors'}`;
    case 'failing':
      return fix.occurrences === 1 || fix.occurrences === undefined
        ? `happened again in ${fix.source}`
        : `happened ${shortCount(fix.occurrences)} more times in ${fix.source}`;
  }
}

/** A fix's state in a word or two: Fixing until it settles, then Fixed locally or Still failing. */
export function fixPhase(fix: Pick<FixProgress, 'phase'>): string {
  return fix.phase === 'fixed' ? 'Fixed locally' : fix.phase === 'failing' ? 'Still failing' : 'Fixing';
}
