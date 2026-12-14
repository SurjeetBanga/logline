import type { EventScope } from './event-scope';
import { create } from './dom';

/** One stop of the tour: the control it spotlights, and what to say about it. */
export interface TourStep {
  target: string;
  /** Spotlighted instead while the target is hidden, such as the rail's add button when the rail is collapsed. */
  fallback?: string;
  /** A narrower part of the target to spotlight when there is one, such as the first row of the table. */
  select?: string;
  title: string;
  text: string;
  /** Something to type or click to try it. */
  example?: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    target: 'sourceRail',
    title: 'Your sources',
    text: 'Everything Logline captures, in one list: terminals, tasks, debug sessions, OpenTelemetry, and imports. Click one to see only its logs; point at it to stop or remove it. The + in its header adds logs: a command, a file, a browser, OpenTelemetry, an import, or a remote log service, CI system, or database.',
  },
  {
    target: 'railAddConnection',
    fallback: 'sourceRail',
    title: 'Production, next to local',
    text: 'Connect a log service, CI, or database, or + beside Remote once you have one, opens a form for Datadog, Postgres, MySQL or Aurora, MongoDB, or SQLite that tests it and previews its log table; Edit changes it later. Searches run read-only, and each result is a run you can compare with your own.',
  },
  {
    target: 'searchEditor',
    title: 'Search like you think',
    text: 'Type a filter and press Enter. Filters stack as chips; click one to change it.',
    example: 'level:error service:checkout',
  },
  {
    // The first row's message, not the whole table: the card then
    // has room beside it rather than over it, even in a short panel.
    select: '#logs > tr.event-row .message-content',
    target: 'logsView',
    title: 'Every event, explained',
    text: 'Click a row to open it beside the list, with its fields, stack trace, the line of code that logged it, and the logs around it. The list keeps updating while it is open.',
  },
  {
    target: 'viewTabs',
    title: 'Other angles on the same logs',
    text: 'Analyze charts them, Compare lines production up with your runs, Requests lists the requests your app served and follows one across services, and Metrics charts numbers. More actions → Show opens a tab before it has data.',
  },
  {
    target: 'aiCalls',
    title: 'One place for agents',
    text: 'The AI tab follows each error you hand an agent, from Fixing to Fixed locally, with Send back while it still fails. It also shows what is shared and which agent reads it, your Claude Code, Codex, and Copilot sessions, and the LLM calls your app makes.',
  },
  {
    target: 'shareSplit',
    title: 'Bring your agent in',
    text: 'Ask agent hands Copilot, Claude Code, or Codex a task, such as fixing the errors in view, and shares what you choose with them, redacted and read-only. While sharing, it says which agent reads.',
  },
  {
    target: 'statusBar',
    title: 'What is running',
    text: 'Capture turns terminal capture on and off here. The check mark opens a panel for capture, the OpenTelemetry receiver, agents, and memory, with a link to troubleshooting.',
  },
];

function shown(element: HTMLElement | null): element is HTMLElement {
  for (let node = element; node; node = node.parentElement) if (node.hidden) return false;
  return Boolean(element);
}

/**
 * A guided tour of the Logs panel: each stop dims the panel, spotlights one
 * control, and explains it in a card with Back, Next, and Skip. Escape skips.
 */
export function createTour(
  scope: EventScope,
  actions: {
    /** Show the Logs tab and open the rail before a stop that needs them. */
    prepare(): void;
    /** The tour ended, finished or skipped. */
    ended(finished: boolean): void;
    /** Open the Logline side bar, which the tour cannot point at from inside the panel. */
    showSideBar(): void;
  },
  steps: TourStep[] = TOUR_STEPS,
) {
  let index = -1;
  let layer: HTMLElement | undefined;
  let previousFocus: HTMLElement | undefined;

  function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
    const element = create('button', `tour-button ${className}`, label);
    scope.click(element, onClick);
    return element;
  }

  function close(finished: boolean): void {
    if (!layer) return;
    layer.remove();
    layer.replaceChildren();
    layer = undefined;
    index = -1;
    previousFocus?.focus?.();
    // The next tour returns focus to wherever it is started from.
    previousFocus = undefined;
    actions.ended(finished);
  }

  /** The last card: where to go next, and how to see the tour again. */
  function finish(): void {
    if (!layer) return;
    // Past the last stop, so a resize shows this card again rather than the last stop.
    index = steps.length;
    const card = create('div', 'tour-card tour-done');
    card.role = 'dialog';
    card.ariaModal = 'true';
    card.setAttribute('aria-labelledby', 'tourTitle');
    const title = create('h2');
    title.id = 'tourTitle';
    title.textContent = 'You’re set';
    const text = create('p');
    text.textContent =
      'The Logline side bar sits beside your code: Run starts your app with its logs captured here, Needs attention lists what is failing and the fixes handed to an agent, and Agents shows their tokens and sessions. See the tour again from More actions → Take the tour.';
    const row = create('div', 'tour-actions');
    const done = button('Done', 'tour-primary', () => close(true));
    row.append(
      button('Replay', 'tour-secondary', () => start()),
      button('Open side bar', 'tour-secondary', () => {
        close(true);
        actions.showSideBar();
      }),
      done,
    );
    card.append(title, text, row);
    layer.replaceChildren(backdrop(), card);
    done.focus();
  }

  function backdrop(): HTMLElement {
    const element = create('div', 'tour-backdrop');
    return element;
  }

  function show(next: number): void {
    if (!layer) return;
    if (next >= steps.length) {
      finish();
      return;
    }
    index = Math.max(0, next);
    actions.prepare();
    const step = steps[index];
    const target = [
      step.select ? document.querySelector<HTMLElement>(step.select) : null,
      ...[step.target, step.fallback].map((id) => (id ? document.getElementById(id) : null)),
    ].find(shown);
    const card = create('div', 'tour-card');
    card.role = 'dialog';
    card.ariaModal = 'true';
    card.setAttribute('aria-labelledby', 'tourTitle');
    card.setAttribute('aria-describedby', 'tourText');
    const head = create('div', 'tour-head');
    const counter = create('span', 'tour-counter', `${index + 1} of ${steps.length}`);
    head.append(
      counter,
      button('Skip tour', 'tour-skip', () => close(false)),
    );
    const title = create('h2');
    title.id = 'tourTitle';
    title.textContent = step.title;
    const text = create('p');
    text.id = 'tourText';
    text.textContent = step.text;
    card.append(head, title, text);
    if (step.example) {
      const example = create('p', 'tour-example');
      example.append(document.createTextNode('Try it: '));
      const code = create('code', '', step.example);
      example.append(code);
      card.append(example);
    }
    const row = create('div', 'tour-actions');
    const dots = create('span', 'tour-dots');
    dots.ariaHidden = 'true';
    for (let dot = 0; dot < steps.length; dot++) {
      const item = create('span', dot === index ? 'tour-dot current' : dot < index ? 'tour-dot seen' : 'tour-dot');
      dots.append(item);
    }
    row.append(dots);
    if (index > 0) row.append(button('Back', 'tour-secondary', () => show(index - 1)));
    const forward = button(index === steps.length - 1 ? 'Finish' : 'Next', 'tour-primary', () => show(index + 1));
    row.append(forward);
    card.append(row);
    const children: HTMLElement[] = [];
    if (target) {
      target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      const box = target.getBoundingClientRect();
      const spot = create('div', 'tour-spotlight');
      const pad = 4;
      spot.style.left = `${Math.max(0, box.left - pad)}px`;
      spot.style.top = `${Math.max(0, box.top - pad)}px`;
      spot.style.width = `${box.width + pad * 2}px`;
      spot.style.height = `${box.height + pad * 2}px`;
      children.push(spot);
    } else children.push(backdrop());
    children.push(card);
    layer.replaceChildren(...children);
    if (target) placeCard(card, target.getBoundingClientRect());
    forward.focus();
  }

  /**
   * Put the card next to the spotlight, never over it: below, above, to the right, or to the
   * left, the first side with room for the card as drawn. A target filling the panel, such as
   * the Sources rail, usually leaves room only beside it. Inside it is the last resort.
   */
  function placeCard(card: HTMLElement, box: DOMRect): void {
    const gap = 12;
    const margin = 8;
    const width = card.offsetWidth || 340;
    const height = card.offsetHeight || 200;
    const viewWidth = window.innerWidth;
    const viewHeight = window.innerHeight;
    const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
    const alongX = clamp(box.left, margin, viewWidth - width - margin);
    const alongY = clamp(box.top, margin, viewHeight - height - margin);
    let left: number;
    let top: number;
    if (box.bottom + gap + height <= viewHeight - margin) [left, top] = [alongX, box.bottom + gap];
    else if (box.top - gap - height >= margin) [left, top] = [alongX, box.top - gap - height];
    else if (box.right + gap + width <= viewWidth - margin) [left, top] = [box.right + gap, alongY];
    else if (box.left - gap - width >= margin) [left, top] = [box.left - gap - width, alongY];
    else [left, top] = [alongX, clamp(box.top + gap, margin, viewHeight - height - margin)];
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
    card.style.bottom = '';
  }

  function start(): void {
    previousFocus ??= document.activeElement as HTMLElement | undefined;
    if (!layer) {
      layer = create('div');
      layer.className = 'tour-layer';
      document.body.append(layer);
    }
    show(0);
  }

  scope.listen(document, 'keydown', (event) => {
    if (!layer) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(false);
    } else if (event.key === 'Tab') {
      // The panel behind the card is dimmed, so Tab goes around the card's buttons.
      const buttons = [...layer.querySelectorAll<HTMLElement>('.tour-button')];
      if (!buttons.length) return;
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement as HTMLElement);
      const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next].focus();
    }
  });
  // Spotlights follow the panel's layout; a resize puts the current stop back in place.
  scope.listen(window, 'resize', () => {
    if (layer && index >= 0) show(index);
  });

  return {
    start,
    active: () => Boolean(layer),
    step: () => index,
  };
}
