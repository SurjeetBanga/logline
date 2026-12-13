import type { EmptyAction } from '../protocol/messages';
import type { WelcomeChoice } from '../core/usage-events';
import type { Elements } from './dom';
import type { EventScope } from './event-scope';
import type { Popover } from './popovers';
import type { ViewerState } from './state';
import { createTour } from './tour';
import type { WebviewApi } from './types';
import type { createViews } from './views';

/** The first-run choice each way in of the empty table counts as; How to fix it is not a way in. */
const WELCOME_ACTIONS: Partial<Record<EmptyAction, WelcomeChoice>> = {
  runCommand: 'run',
  capture: 'capture',
  openFile: 'file',
  connection: 'connection',
  agent: 'agent',
};

/**
 * The first run: a welcome inside the empty table, beside the ways to get logs in, and, once the first logs
 * arrive, an offer of the tour, which then has rows to point at. Also the tour itself, from the menu or the guide.
 *
 * Returns the tour's start, and what to call with each snapshot's count of retained logs.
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
  const tour = createTour(scope, {
    prepare: () => {
      if (views.active() !== 'logs') views.show('logs');
      for (const popover of popovers) popover.close();
    },
    ended: (finished) => post({ type: 'tourEnded', finished }),
  });
  function startTour(): void {
    elements.tourHint.hidden = true;
    tour.start();
  }
  scope.click(elements.takeTour, () => startTour());
  /** Leave the tour offer, counting what was chosen. */
  const offerAnswered = (choice: WelcomeChoice) => () => {
    elements.tourHint.hidden = true;
    post({ type: 'onboardingSeen', choice });
  };
  scope.click(elements.tourHintStart, () => {
    offerAnswered('tour')();
    tour.start();
  });
  scope.click(elements.tourHintDismiss, offerAnswered('dismissed'));
  let welcomeChosen = false;
  for (const [button, action] of [
    [elements.emptyCapture, 'capture'],
    [elements.emptyRunCommand, 'runCommand'],
    [elements.emptyShellDocs, 'shellDocs'],
    [elements.emptyOpenFile, 'openFile'],
    [elements.emptyConnection, 'connection'],
    [elements.emptyAgent, 'agent'],
  ] as const)
    scope.click(button, () => {
      // The first way in taken from the welcome is what the first run led to.
      const choice = WELCOME_ACTIONS[action];
      if (state.welcomeOpen && choice && !welcomeChosen) {
        welcomeChosen = true;
        post({ type: 'onboardingSeen', choice });
      }
      post({ type: 'emptyAction', action });
    });

  // The host marks the welcome seen once it shows, so a later window does not welcome again. Until the first logs
  // arrive, a panel rebuilt in this window, such as by switching to the Terminal tab and back, keeps welcoming.
  if (document.body?.dataset.firstRun === 'true') {
    state.welcomeOpen = true;
    saveState();
    post({ type: 'onboardingSeen' });
  }

  /** Each snapshot: the welcome shows while nothing is captured, and gives way to the tour offer when logs arrive. */
  function received(total: number): void {
    if (state.welcomeOpen && total > 0) {
      state.welcomeOpen = false;
      saveState();
      elements.tourHint.hidden = false;
    }
    // Only beside the ways in: not over a connection's own empty message.
    elements.emptyWelcome.hidden = elements.welcomeNote.hidden = !state.welcomeOpen || elements.emptyActions.hidden;
  }

  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [startTour, received] as const;
}
