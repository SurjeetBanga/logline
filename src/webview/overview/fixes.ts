import type { FixAction, OverviewFix } from '../../protocol/overview';
import { shortCount, type Ctx } from './dom';
import { icons } from './menu';

// The errors handed to an agent with Fix, each as a card in the Errors section: the steps from handing it over to
// a run that shows whether the error is gone, then the result, with what to do next.

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What a fix is doing now, or what the run after the change showed, in one line. */
export function fixLine(fix: OverviewFix): string {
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

/** A card's title: who is fixing it, or what the run after the change showed. */
export function fixTitle(fix: OverviewFix): string {
  if (fix.phase === 'fixed') return 'Fixed and verified';
  if (fix.phase === 'failing') return 'Not fixed yet';
  return `Fixing with ${fix.agent}`;
}

/** A fix as a row at the top of Errors: its state, the error, and one line on where it stands. */
export function fixCard(ctx: Ctx, fix: OverviewFix) {
  const { dom, host } = ctx;
  const { el, text, keyed, svg } = dom;
  const settled = fix.phase === 'fixed' || fix.phase === 'failing';
  const post = (action: FixAction) => () => host.post({ type: 'fix', id: fix.id, action });
  const action = (name: FixAction, label: string) => {
    const node = keyed(el('button', 'fix-action', label), `fix:${name}:${fix.id}`);
    node.addEventListener('click', post(name));
    return node;
  };

  const icon =
    fix.phase === 'fixed'
      ? svg('fix-icon', ...icons.check)
      : fix.phase === 'failing'
        ? svg('fix-icon', ...icons.warning)
        : el('span', 'fix-icon spinner');
  const close = keyed(el('button', 'run-action', svg('', ...icons.cross)), `fix:close:${fix.id}`);
  const closeName = settled ? 'Dismiss' : 'Stop watching this fix';
  close.title = closeName;
  close.setAttribute('aria-label', closeName);
  close.addEventListener('click', post('dismiss'));

  // The error itself opens its events: the one it started from, or the one that failed again.
  const message = keyed(el('button', 'grow fix-message', fix.message), `fix:show:${fix.id}`);
  message.title = [fix.message, fix.location, 'Show the error'].filter(Boolean).join('\n');
  message.addEventListener('click', post('show'));
  const lead = fix.phase === 'fixed' ? 'Fixed' : fix.phase === 'failing' ? 'Not fixed' : fix.agent;
  const status = text('fix-line', `${lead} · ${fixLine(fix)}`);
  status.setAttribute('aria-live', 'polite');
  const card = el(
    'div',
    `fix ${fix.phase}`,
    el('div', 'fix-head', icon, message, close),
    el(
      'div',
      'fix-meta',
      status,
      ...(fix.phase === 'failing'
        ? [action('again', 'Send back')]
        : fix.phase === 'fixed'
          ? [action('changes', 'Review')]
          : []),
    ),
  );
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', `${fixTitle(fix)}: ${fix.message}`);
  return card;
}
