import type { EmptyAction } from '../protocol/empty-actions';
import type { TourOfferChoice, WelcomeChoice } from '../core/usage-events';
import type { Elements } from './dom';
import type { EventScope } from './event-scope';
import type { Popover } from './popovers';
import type { ViewerState, WelcomeStage } from './state';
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
    showSideBar: () => post({ type: 'showSideBar' }),
  });
  // The host says so for each panel it builds in the window that first welcomed, and in no later one, so a stage
  // saved with the panel's state does not welcome again in a later window.
  const welcoming = document.body?.dataset.firstRun === 'true';
  const stage = (next: WelcomeStage) => {
    state.welcome = next;
    saveState();
  };
  const welcomeShown = () => welcoming && (state.welcome === 'open' || state.welcome === 'toured');
  /** Leave the tour offer, counting the answer. */
  function offerAnswered(offer: TourOfferChoice): void {
    stage('done');
    elements.tourHint.hidden = true;
    post({ type: 'onboardingSeen', offer });
  }
  function startTour(): void {
    // Taken while it is offered, the tour answers the offer; taken before, it is not offered for the first logs.
    if (welcoming && state.welcome === 'offer') offerAnswered('tour');
    else if (welcoming && state.welcome === 'open') stage('toured');
    elements.tourHint.hidden = true;
    tour.start();
  }
  scope.click(elements.takeTour, () => startTour());
  scope.click(elements.tourHintStart, () => startTour());
  scope.click(elements.tourHintDismiss, () => offerAnswered('dismissed'));
  for (const [button, action] of [
    [elements.emptyCapture, 'capture'],
    [elements.emptyRunCommand, 'runCommand'],
    [elements.emptyShellDocs, 'shellDocs'],
    [elements.emptyPowershell, 'powershell'],
    [elements.emptyShellFix, 'shellFix'],
    [elements.emptyOpenFile, 'openFile'],
    [elements.emptyConnection, 'connection'],
    [elements.emptyAgent, 'agent'],
  ] as const)
    scope.click(button, () => {
      // The first way in taken from the welcome is what the first run led to, counted once, in a rebuilt panel too.
      const choice = WELCOME_ACTIONS[action];
      if (welcomeShown() && choice && !state.welcomeChosen) {
        state.welcomeChosen = true;
        saveState();
        post({ type: 'onboardingSeen', choice });
      }
      post({ type: 'emptyAction', action });
    });

  // The host marks the welcome seen once it shows, so a later window does not welcome again. Until the first logs
  // arrive, a panel rebuilt in this window, such as by switching to the Terminal tab and back, keeps welcoming.
  if (welcoming && !state.welcome) {
    stage('open');
    post({ type: 'onboardingSeen' });
  }

  /**
   * Each snapshot's count of retained logs, once its rows are on screen: the welcome shows while nothing is
   * captured, and gives way to the tour offer when logs arrive, which stays until it is answered.
   */
  function received(total: number): void {
    if (welcomeShown() && total > 0) stage(state.welcome === 'open' ? 'offer' : 'done');
    elements.tourHint.hidden = !welcoming || state.welcome !== 'offer' || !total;
    // Only beside the ways in: not over a connection's own empty message.
    elements.emptyWelcome.hidden = elements.welcomeNote.hidden = !welcomeShown() || elements.emptyActions.hidden;
  }

  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [startTour, received] as const;
}
