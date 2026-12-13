import type { AgentAskView } from '../protocol/agent-messages';
import { create } from './dom';
import type { EventScope } from './event-scope';
import type { WebviewApi } from './types';

type Fix = NonNullable<AgentAskView['fixes']>[number];

// Where a fix stands, as the banner's pill says it.
const PHASES: Record<Fix['phase'], string> = {
  handed: 'Waiting for changes',
  changed: 'Files changed',
  checking: 'Checking',
  fixed: 'Fixed locally',
  failing: 'Still failing',
};

/**
 * A thin banner above the table while an error handed to an agent is being fixed: what, with whom, and where it
 * stands, with Show error, Send back once it is still failing, and Dismiss.
 */
export function createFixBanner(banner: HTMLElement, api: WebviewApi, scope: EventScope) {
  let shown = '';
  scope.click(banner, (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('button[data-action]');
    const id = banner.dataset.id;
    const action = button?.dataset.action;
    if (id && (action === 'show' || action === 'again' || action === 'dismiss'))
      api.postMessage({ type: 'fixAction', id, action });
  });
  const action = (name: string, text: string, title: string, className = 'link-button') => {
    const button = create('button', className, text);
    button.dataset.action = name;
    button.title = title;
    return button;
  };
  return (fix: Fix | undefined) => {
    const next = fix ? JSON.stringify(fix) : '';
    if (next === shown) return;
    shown = next;
    banner.hidden = !fix;
    if (!fix) return banner.replaceChildren();
    banner.dataset.id = fix.id;
    banner.dataset.phase = fix.phase;
    const dismiss = action('dismiss', '×', 'Dismiss: stop following this fix', 'fix-dismiss');
    dismiss.ariaLabel = 'Dismiss';
    banner.replaceChildren(
      create('span', 'fix-mark', '✦'),
      create('span', 'fix-text', `Fixing ‘${fix.message}’ with ${fix.agent}`),
      create('span', 'fix-phase', PHASES[fix.phase]),
      action('show', 'Show error', 'Show the error in the logs'),
      ...(fix.phase === 'failing'
        ? [action('again', 'Send back', `Hand the error back to ${fix.agent} as it happened again`)]
        : []),
      dismiss,
    );
  };
}
