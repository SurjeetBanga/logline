import type { FixAction, OverviewFix } from '../../protocol/overview';
import { shortCount, type Ctx } from './dom';
import { icons } from './menu';

// The errors handed to an agent with Fix, each as a card in the Errors section: the steps from handing it over to
// a run that shows whether the error is gone, then the result, with what to do next.

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** A step of a fix: done, the one under way, or still to come. */
type Step = ['done' | 'now' | 'todo', string];

/** The steps of a fix that has not settled, in order. */
export function fixSteps(fix: OverviewFix): Step[] {
  const changed = fix.phase !== 'handed';
  const checking = fix.phase === 'checking';
  return [
    ['done', `Sent the error and its logs to ${fix.agent}`],
    changed ? ['done', `${plural(fix.files, 'file')} changed`] : ['now', `Waiting for ${fix.agent} to change the code`],
    checking
      ? ['now', `Checking ${fix.source}…`]
      : ['todo', fix.rerun ? `Run ${fix.source} again once the changes settle` : `Wait for ${fix.source} to run again`],
    ['todo', 'Check the error is gone and nothing new broke'],
  ];
}

/** What a settled fix found. */
export function fixResult(fix: OverviewFix): string {
  if (fix.phase === 'failing')
    return `It happened ${fix.occurrences === 1 ? 'again' : `${shortCount(fix.occurrences ?? 0)} more times`} in ${fix.source}.`;
  const others = fix.errors ? `${plural(fix.errors, 'other error')} logged.` : 'No other errors.';
  return `It did not happen in ${plural(fix.events ?? 0, 'event')} from ${fix.source} since the change. ${others}`;
}

const TITLES: Record<OverviewFix['phase'], (fix: OverviewFix) => string> = {
  handed: (fix) => `Fixing with ${fix.agent}`,
  changed: (fix) => `Fixing with ${fix.agent}`,
  checking: (fix) => `Fixing with ${fix.agent}`,
  fixed: () => 'Fixed and verified',
  failing: () => 'Not fixed yet',
};

export function fixCard(ctx: Ctx, fix: OverviewFix) {
  const { dom, host } = ctx;
  const { el, text, keyed, svg } = dom;
  const settled = fix.phase === 'fixed' || fix.phase === 'failing';
  const post = (action: FixAction) => () => host.post({ type: 'fix', id: fix.id, action });
  const button = (action: FixAction, name: string, primary = false) => {
    const node = keyed(
      el('button', primary ? 'button small' : 'button small secondary', name),
      `fix:${action}:${fix.id}`,
    );
    node.addEventListener('click', post(action));
    return node;
  };

  const icon =
    fix.phase === 'fixed'
      ? svg('fix-icon', ...icons.check)
      : fix.phase === 'failing'
        ? svg('fix-icon', ...icons.warning)
        : svg('fix-icon', ...icons.sparkle);
  const close = keyed(el('button', 'run-action', svg('', ...icons.cross)), `fix:close:${fix.id}`);
  const closeName = settled ? 'Dismiss' : 'Stop watching this fix';
  close.title = closeName;
  close.setAttribute('aria-label', closeName);
  close.addEventListener('click', post('dismiss'));

  const card = el(
    'div',
    `fix ${fix.phase}`,
    el('div', 'fix-head', icon, text('grow fix-title', TITLES[fix.phase](fix)), close),
    text('fix-message', fix.message),
  );
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', `${TITLES[fix.phase](fix)}: ${fix.message}`);
  if (fix.location) card.append(text('fix-where muted', fix.location));
  if (!settled) {
    const list = el('ol', 'fix-steps');
    for (const [state, words] of fixSteps(fix)) {
      const mark =
        state === 'done'
          ? svg('step-mark', ...icons.check)
          : state === 'now'
            ? el('span', 'step-mark spinner')
            : el('span', 'step-mark pending');
      const item = el('li', `step ${state}`, mark, text('grow', words));
      if (state === 'now') item.setAttribute('aria-current', 'step');
      list.append(item);
    }
    card.append(list);
    return card;
  }
  card.append(text('fix-result', fixResult(fix)));
  card.append(
    fix.phase === 'failing'
      ? el('div', 'fix-actions', button('again', 'Send back', true), button('show', 'Show error'))
      : el('div', 'fix-actions', button('changes', 'Review changes'), button('dismiss', 'Done', true)),
  );
  return card;
}
