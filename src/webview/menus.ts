import type { GuideStatus } from '../protocol/messages';
import { createAboutDialog } from './about-dialog';
import type { Elements } from './dom';
import type { EventScope } from './event-scope';
import { createFeedbackForm } from './feedback-form';
import type { createPopovers } from './popovers';
import type { WebviewApi } from './types';

type CreatePopover = ReturnType<typeof createPopovers>['createPopover'];

/**
 * The toolbar's menus and panels: the level filter, search help and tools, the fields picker,
 * More actions with the dialogs it opens, and Add logs on the Sources rail.
 */
export function createMenus(elements: Elements, api: WebviewApi, scope: EventScope, createPopover: CreatePopover) {
  let guideUnread = document.body?.dataset.guideUnread === 'true';
  elements.helpBadge.hidden = !guideUnread;

  createPopover(
    elements.levelButton.closest<HTMLElement>('.popover-container')!,
    elements.levelButton,
    elements.levelMenu,
  );

  createPopover(
    elements.searchHelp.closest<HTMLElement>('.popover-container')!,
    elements.searchHelp,
    elements.searchHelpPanel,
  );

  createPopover(
    elements.searchTools.closest<HTMLElement>('.popover-container')!,
    elements.searchTools,
    elements.searchToolsPanel,
  );

  createPopover(
    elements.viewButton.closest<HTMLElement>('.popover-container')!,
    elements.viewButton,
    elements.viewPanel,
  );

  const actionsContainer = elements.moreActions.closest<HTMLElement>('.popover-container')!;
  const actionsMenu = createPopover(actionsContainer, elements.moreActions, elements.actionsMenu);
  const actionItems = [
    elements.copyResults,
    elements.export,
    elements.breakOnLogs,
    elements.clear,
    elements.showMetrics,
    elements.showIssues,
    elements.showCompare,
    elements.config,
    elements.help,
    elements.takeTour,
    elements.suggestFeature,
    elements.about,
  ];
  // Copy filtered results is hidden without a filter; keyboard navigation skips it.
  const shownActions = () => actionItems.filter((item) => !item.hidden);
  menuKeys(actionsContainer, elements.moreActions, elements.actionsMenu, actionsMenu, shownActions);
  for (const item of actionItems) scope.click(item, () => actionsMenu.close(true));

  // Suggest a feature and Vote on what's next, from More actions or the Command Palette.
  const feedback = createFeedbackForm(
    {
      dialog: elements.feedbackDialog,
      form: elements.feedbackForm,
      cancel: elements.feedbackCancel,
      suggestTab: elements.feedbackSuggestTab,
      voteTab: elements.feedbackVoteTab,
      suggest: elements.feedbackSuggest,
      vote: elements.feedbackVote,
      area: elements.feedbackArea,
      text: elements.feedbackText,
      count: elements.feedbackCount,
      preview: elements.feedbackPreview,
      choices: elements.feedbackChoices,
      note: elements.feedbackNote,
      status: elements.feedbackStatus,
      send: elements.feedbackSend,
      github: elements.feedbackGithub,
    },
    api,
    scope,
  );
  const about = createAboutDialog(
    {
      dialog: elements.aboutDialog,
      close: elements.aboutClose,
      version: elements.aboutVersion,
      editor: elements.aboutEditor,
      system: elements.aboutSystem,
      buttons: {
        whatsNew: elements.aboutWhatsNew,
        author: elements.aboutAuthor,
        github: elements.aboutGithub,
        issue: elements.aboutIssue,
        copy: elements.aboutCopy,
      },
    },
    api,
    scope,
  );

  scope.click(elements.help, () => api.postMessage({ type: 'showGuide', section: guideUnread ? 'whatsNew' : 'guide' }));
  // Buttons that only ask the host for something, as a list: each name is then spelled once in the shipped script.
  for (const [button, request] of [
    [elements.config, { type: 'config' }],
    [elements.manage, { type: 'manageServers' }],
    [elements.import, { type: 'import' }],
    [elements.openBrowser, { type: 'openBrowser' }],
    [elements.suggestFeature, { type: 'suggestFeature' }],
    [elements.about, { type: 'showAbout' }],
    [elements.railAddRun, { type: 'run' }],
    [elements.railAddFile, { type: 'followFile' }],
    [elements.railAddSystem, { type: 'followSystemLog' }],
    [elements.railAddDocker, { type: 'followDocker' }],
    [elements.railAddKubernetes, { type: 'followKubernetes' }],
    [elements.railAddService, { type: 'addConnection', category: 'logs' }],
    [elements.railAddCi, { type: 'addConnection', category: 'ci' }],
    [elements.railAddDatabase, { type: 'addConnection', category: 'database' }],
    [elements.railAddAgents, { type: 'showAgentSessions' }],
    [elements.railAddOtlp, { type: 'toggleOtlp', enabled: true }],
  ] as const)
    scope.click(button, () => api.postMessage(request));
  // Add logs, on the Sources rail: every way to bring logs in.
  const addContainer = elements.railAdd.closest<HTMLElement>('.popover-container')!;
  const addMenu = createPopover(addContainer, elements.railAdd, elements.railAddMenu);
  const addItems = [
    elements.railAddRun,
    elements.manage,
    elements.railAddFile,
    elements.railAddSystem,
    elements.railAddDocker,
    elements.railAddKubernetes,
    elements.openBrowser,
    elements.railAddOtlp,
    elements.railAddAgents,
    elements.import,
    elements.railAddService,
    elements.railAddCi,
    elements.railAddDatabase,
  ];
  menuKeys(addContainer, elements.railAdd, elements.railAddMenu, addMenu, () =>
    addItems.filter((item) => !item.hidden),
  );
  for (const item of addItems) scope.click(item, () => addMenu.close(true));

  /** Whether the guide has news, which its button in More actions says. */
  function updateGuideStatus(status: GuideStatus): void {
    guideUnread = status.unread;
    elements.helpBadge.hidden = !status.unread;
    elements.help.title = status.unread
      ? `Open the Logline Guide · New in ${status.version}`
      : 'Open the Logline Guide';
  }

  /** A menu's keyboard: arrows, Home, and End move between its shown items, and Tab or leaving it closes it. */
  function menuKeys(
    container: HTMLElement,
    trigger: HTMLElement,
    menu: HTMLElement,
    popover: { isOpen(): boolean; open(): void; close(restoreFocus?: boolean): void },
    shownItems: () => HTMLElement[],
  ): void {
    scope.click(trigger, () => {
      if (popover.isOpen()) shownItems()[0].focus();
    });
    scope.listen(trigger, 'keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      popover.open();
      const items = shownItems();
      items[event.key === 'ArrowUp' ? items.length - 1 : 0].focus();
    });
    scope.listen(menu, 'keydown', (event) => {
      if (event.key === 'Tab') {
        popover.close(true);
        return;
      }
      const items = shownItems();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : event.key === 'ArrowDown'
              ? (index + 1) % items.length
              : event.key === 'ArrowUp'
                ? (index - 1 + items.length) % items.length
                : undefined;
      if (next === undefined) return;
      event.preventDefault();
      items[next].focus();
    });
    scope.listen(container, 'focusout', (event) => {
      if (!container.contains(event.relatedTarget as Node | null)) popover.close();
    });
  }

  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [actionsMenu, addMenu, feedback, about, updateGuideStatus] as const;
}
