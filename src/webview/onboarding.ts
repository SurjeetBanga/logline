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
  // Shorter than `api.postMessage` at each of this module's many requests, once minified.
  const post: WebviewApi['postMessage'] = (request) => api.postMessage(request);
  // The tour: one stop per area of the panel, from the menu, the guide, or the first-run welcome.
  const tour = createTour(scope, {
    prepare: () => {
      if (views.active() !== 'logs') views.show('logs');
      for (const popover of popovers) popover.close();
    },
    ended: (finished) => post({ type: 'tourEnded', finished }),
  });
  function startTour(): void {
    elements.tourHint.hidden = true;
    if (elements.welcomeDialog.open) elements.welcomeDialog.close();
    tour.start();
  }
  scope.click(elements.takeTour, () => startTour());
  scope.click(elements.tourHintStart, () => startTour());
  scope.click(elements.tourHintDismiss, () => (elements.tourHint.hidden = true));
  for (const [button, action] of [
    [elements.emptyCapture, 'capture'],
    [elements.emptyRunCommand, 'runCommand'],
    [elements.emptyShellDocs, 'shellDocs'],
    [elements.emptyOpenFile, 'openFile'],
    [elements.emptyBrowser, 'browser'],
    [elements.emptyAgent, 'agent'],
  ] as const)
    scope.click(button, () => post({ type: 'emptyAction', action }));
  /** Leave the welcome, remembering it was seen, and do what was chosen. */
  const welcomeChoice = (choice: WelcomeChoice, then: () => void) => () => {
    elements.welcomeDialog.close();
    welcomeAnswered();
    post({ type: 'onboardingSeen', choice });
    then();
  };
  scope.click(
    elements.welcomeTour,
    welcomeChoice('tour', () => tour.start()),
  );
  scope.click(
    elements.welcomeExplore,
    welcomeChoice('explore', () => (elements.tourHint.hidden = false)),
  );
  scope.click(
    elements.welcomeCapture,
    welcomeChoice('capture', () => post({ type: 'toggleTerminalCapture', enabled: true })),
  );
  scope.click(
    elements.welcomeImport,
    welcomeChoice('import', () => post({ type: 'import' })),
  );
  scope.click(
    elements.welcomeConnection,
    welcomeChoice('connection', () => post({ type: 'addConnection' })),
  );
  scope.click(
    elements.welcomeOtel,
    welcomeChoice('otel', () => post({ type: 'toggleOtlp', enabled: true })),
  );
  // Escape on the welcome counts as exploring: it never shows again.
  scope.listen(elements.welcomeDialog, 'cancel', () => {
    welcomeAnswered();
    post({ type: 'onboardingSeen', choice: 'dismissed' });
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
    post({ type: 'onboardingSeen' });
  } else if (state.welcomeOpen) {
    // Left without an answer: counted as dismissed, like Escape.
    elements.tourHint.hidden = false;
    welcomeAnswered();
    post({ type: 'onboardingSeen', choice: 'dismissed' });
  }

  return startTour;
}
