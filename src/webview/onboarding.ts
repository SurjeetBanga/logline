import type { WelcomeChoice } from '../core/usage-events';
import type { Elements } from './dom';
import type { EventScope } from './event-scope';
import type { Popover } from './popovers';
import type { ViewerState } from './state';
import { createTour } from './tour';
import type { WebviewApi } from './types';
import type { createViews } from './views';

/**
 * The first run: the welcome, the tour and the hint that points to it, and the ways to get logs in
 * that an empty table offers.
 */
export function createOnboarding(
  elements: Elements,
  state: ViewerState,
  api: WebviewApi,
  scope: EventScope,
  views: ReturnType<typeof createViews>,
  popovers: Popover[],
  saveState: () => void,
) {
  // The tour: one stop per area of the panel, from the menu, the guide, or the first-run welcome.
  const tour = createTour(scope, {
    prepare: () => {
      if (views.active() !== 'logs') views.show('logs');
      for (const popover of popovers) popover.close();
    },
    ended: (finished) => api.postMessage({ type: 'tourEnded', finished }),
  });
  function startTour(): void {
    elements.tourHint.hidden = true;
    if (elements.welcomeDialog.open) elements.welcomeDialog.close();
    tour.start();
  }
  scope.listen(elements.takeTour, 'click', () => startTour());
  scope.listen(elements.tourHintStart, 'click', () => startTour());
  scope.listen(elements.tourHintDismiss, 'click', () => (elements.tourHint.hidden = true));
  for (const [button, action] of [
    [elements.emptyCapture, 'capture'],
    [elements.emptyOpenFile, 'openFile'],
    [elements.emptyBrowser, 'browser'],
    [elements.emptyAgent, 'agent'],
  ] as const)
    scope.listen(button, 'click', () => api.postMessage({ type: 'emptyAction', action }));
  /** Leave the welcome, remembering it was seen, and do what was chosen. */
  const welcomeChoice = (choice: WelcomeChoice, then: () => void) => () => {
    elements.welcomeDialog.close();
    welcomeAnswered();
    api.postMessage({ type: 'onboardingSeen', choice });
    then();
  };
  scope.listen(
    elements.welcomeTour,
    'click',
    welcomeChoice('tour', () => tour.start()),
  );
  scope.listen(
    elements.welcomeExplore,
    'click',
    welcomeChoice('explore', () => (elements.tourHint.hidden = false)),
  );
  scope.listen(
    elements.welcomeCapture,
    'click',
    welcomeChoice('capture', () => api.postMessage({ type: 'toggleTerminalCapture', enabled: true })),
  );
  scope.listen(
    elements.welcomeImport,
    'click',
    welcomeChoice('import', () => api.postMessage({ type: 'import' })),
  );
  scope.listen(
    elements.welcomeConnection,
    'click',
    welcomeChoice('connection', () => api.postMessage({ type: 'addConnection' })),
  );
  scope.listen(
    elements.welcomeOtel,
    'click',
    welcomeChoice('otel', () => api.postMessage({ type: 'toggleOtlp', enabled: true })),
  );
  // Escape on the welcome counts as exploring: it never shows again.
  scope.listen(elements.welcomeDialog, 'cancel', () => {
    welcomeAnswered();
    api.postMessage({ type: 'onboardingSeen', choice: 'dismissed' });
    elements.tourHint.hidden = false;
  });
  function welcomeAnswered(): void {
    if (!state.welcomeOpen) return;
    state.welcomeOpen = false;
    saveState();
  }
  // The welcome counts as seen once it opens, not when it is answered: hiding the panel, such as by
  // switching to the Terminal tab, rebuilds it, and an unanswered welcome would open again each time.
  // A panel rebuilt while it was still open points to the tour instead, as closing it with Escape does.
  if (document.body?.dataset.firstRun === 'true' && elements.welcomeDialog.showModal) {
    elements.welcomeDialog.showModal();
    state.welcomeOpen = true;
    saveState();
    api.postMessage({ type: 'onboardingSeen' });
  } else if (state.welcomeOpen) {
    // Left without an answer: counted as dismissed, like Escape.
    elements.tourHint.hidden = false;
    welcomeAnswered();
    api.postMessage({ type: 'onboardingSeen', choice: 'dismissed' });
  }

  return startTour;
}
