import * as vscode from 'vscode';
import type { LogStore } from '../../core/log-store';
import type { AgentLogAccess } from '../agent/agent-access';
import type { Usage } from '../usage';
import {
  GUIDE_SEEN_KEY,
  GUIDE_STATE_KEY,
  guideStatus as getGuideStatus,
  markSectionSeen,
  unseenNewSections,
  type GuideProgress,
  type GuideSeen,
} from './guide-content';
import type { ViewNotifications } from './view-notifications';

/** The guide's Get started steps done in this profile. */
const PROGRESS_KEY = 'logline.onboarding.progress';
/** Set once the first-run welcome was seen, or for a profile that used Logline before it existed. */
const WELCOME_KEY = 'logline.onboarding.welcomed';
/** What Logline stores by itself on any start, so it says nothing about whether someone used it before. */
const AUTOMATIC_KEYS = /^logline\.(?:usage\.|rating$|feedbackPrompt$|update$)/;

/** What onboarding reads from the window when it is asked: usage is attached after the window starts. */
export interface OnboardingHost {
  readonly store: LogStore;
  readonly agentAccess: AgentLogAccess;
  readonly notifications: ViewNotifications;
  readonly usage?: Usage;
}

/**
 * Where someone is with Logline, kept in this profile: the guide's release and its sections seen, its Get
 * started steps done, and whether the first-run welcome was shown.
 */
export class OnboardingProgress {
  private guideOpener?: (section: 'guide' | 'whatsNew') => void;
  /** This window showed the welcome, so each panel built in it carries the first run on. */
  private welcoming = false;

  constructor(
    private readonly host: OnboardingHost,
    private readonly globalState: vscode.Memento,
  ) {}

  guideStatus() {
    return getGuideStatus(this.globalState.get<string>(GUIDE_STATE_KEY));
  }
  /** The guide's sections still marked New: new in this release, and not opened yet. */
  guideNewSections(): string[] {
    return unseenNewSections(this.globalState.get<GuideSeen>(GUIDE_SEEN_KEY));
  }
  /** A new section of the guide was opened, so it stops being marked New. */
  async guideSectionSeen(id: string): Promise<void> {
    this.host.usage?.record('guide_section', { section: id });
    const next = markSectionSeen(this.globalState.get<GuideSeen>(GUIDE_SEEN_KEY), id);
    if (next) await this.globalState.update(GUIDE_SEEN_KEY, next);
  }
  async acknowledgeGuide(): Promise<void> {
    await this.globalState.update(GUIDE_STATE_KEY, this.guideStatus().version);
    this.host.notifications.send({ type: 'guideStatus', ...this.guideStatus() });
  }
  setGuideOpener(opener: (section: 'guide' | 'whatsNew') => void): void {
    this.guideOpener = opener;
  }
  /** Open the guide, or its What's new, where the editor can show it. */
  openGuide(section: 'guide' | 'whatsNew'): void {
    this.guideOpener?.(section);
  }
  /** How far someone has got, for the guide's Get started steps. Each step stays done once it is. */
  guideProgress(): GuideProgress {
    if (this.host.store.captured > 0) this.markProgress('captured');
    if (this.host.agentAccess.status().active) this.markProgress('shared');
    const done = this.globalState.get<Partial<GuideProgress>>(PROGRESS_KEY) ?? {};
    return { captured: done.captured === true, searched: done.searched === true, shared: done.shared === true };
  }
  /** Tick off one of the guide's Get started steps; it stays done. */
  markProgress(step: keyof GuideProgress): void {
    const done = this.globalState.get<Partial<GuideProgress>>(PROGRESS_KEY) ?? {};
    if (done[step]) return;
    void Promise.resolve(this.globalState.update(PROGRESS_KEY, { ...done, [step]: true })).catch(() => undefined);
    // The Welcome page walkthrough ticks its search step off from this.
    if (step === 'searched') void vscode.commands?.executeCommand?.('setContext', 'logline.searched', true);
  }
  /**
   * Whether the Logs panel should welcome someone: only on a fresh install. A
   * profile with anything stored, such as saved searches or the guide's last
   * seen version, used Logline before the welcome existed and never sees it.
   * It stays a first run for the rest of the window that showed the welcome, and for no later one.
   */
  firstRun(): boolean {
    if (this.welcoming) return true;
    if (this.globalState.get<boolean>(WELCOME_KEY)) return false;
    const stored = this.globalState.keys?.() ?? [];
    if (stored.some((key) => key !== WELCOME_KEY && !AUTOMATIC_KEYS.test(key))) {
      void Promise.resolve(this.globalState.update(WELCOME_KEY, true)).catch(() => undefined);
      return false;
    }
    return true;
  }
  /** The welcome was shown: it does not show again, whether or not it was answered. */
  welcomed(): void {
    this.welcoming = true;
    void Promise.resolve(this.globalState.update(WELCOME_KEY, true)).catch(() => undefined);
  }
}
