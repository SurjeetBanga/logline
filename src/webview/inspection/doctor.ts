import type { DoctorAction, DoctorFindingView, Snapshot } from '../../protocol/messages';
import type { EventScope } from '../event-scope';
import type { WebviewApi } from '../types';
import { icon } from './details';
import { cardButton, create, infoCard, type Elements } from '../dom';

const GROUPS: { codes: string[]; title: string }[] = [
  { codes: ['secret'], title: 'Secrets in logs' },
  { codes: ['personal'], title: 'Personal data in logs' },
  { codes: ['quiet-failure'], title: 'Failures logged below warning' },
  { codes: ['missing-exception'], title: 'Errors logged without the exception' },
  { codes: ['contextless'], title: 'Errors without a request or trace id' },
  { codes: ['noisy'], title: 'Noisy statements' },
  { codes: ['oversized'], title: 'Oversized events' },
  { codes: ['unstructured'], title: 'Values formatted into messages' },
  {
    codes: ['unnamed-service', 'span-name-ids', 'unmarked-error', 'missing-route', 'old-attributes', 'unit-in-name'],
    title: 'OpenTelemetry conventions',
  },
];

/** A short location for a statement, `File.java:38`, with the full path kept for tooltips. */
export function siteLabel(file: string, line: number): string {
  return `${file.slice(file.lastIndexOf('/') + 1)}:${line}`;
}

/** What a finding's buttons do; `example` is handled in the panel, the rest by the host. */
type PanelAction = DoctorAction | 'example' | 'trace' | 'parse';

/** A button that acts on a finding. */
export function doctorButton(action: PanelAction, label: string, title: string, siteId?: string): HTMLButtonElement {
  const button = create('button', 'doctor-action', label);
  button.title = title;
  button.dataset.doctorAction = action;
  if (siteId !== undefined) button.dataset.siteId = siteId;
  return button;
}

/** Thumbs up and down: whether this kind of finding helps, counted when usage counts are on. */
export function feedbackButtons(code: string): HTMLElement {
  const group = create('span', 'doctor-feedback');
  group.dataset.code = code;
  for (const [helpful, name, title] of [
    [true, 'thumbsUp', 'This kind of finding is useful'],
    [false, 'thumbsDown', 'This kind of finding is not useful'],
  ] as const) {
    const button = create('button', 'doctor-action doctor-vote');
    button.append(icon(name));
    button.title = title;
    button.ariaLabel = title;
    button.dataset.doctorFeedback = String(helpful);
    button.dataset.code = code;
    group.append(button);
  }
  return group;
}

export const DOCTOR_ACTION_TITLES = {
  fix: 'Open the statement and show its quick fixes: lower the level, pass the exception, ignore the finding, or fix it with Copilot',
  showEvents: 'Filter the Logs panel to the events this statement logged',
  parse: 'Write a parsing rule that reads this statement’s lines into fields, until it logs them as fields',
  open: 'Open the log statement in the editor',
};

/**
 * The Issues chip in the status bar and the list of findings it opens, so what log doctor reports in the
 * Problems panel is also visible next to the logs.
 */
export function createDoctor(
  elements: Pick<Elements, 'issuesChip' | 'doctorCount' | 'doctorView' | 'doctorList'>,
  api: WebviewApi,
  scope: EventScope,
  {
    hostActionTaken,
    showExample,
    showTrace,
    stateChanged,
  }: {
    /** Runs after a finding in the tab asks the host to act, such as showing its events. */
    hostActionTaken: (action: DoctorAction) => void;
    showExample: (id: number) => void;
    showTrace: (traceId: string) => void;
    /** Runs when log doctor turns on or off, or its count changes. */
    stateChanged: (enabled: boolean, total: number) => void;
  },
) {
  const { issuesChip: button, doctorCount: count, doctorView: panel, doctorList: list } = elements;
  // The host sends the list only when it changes; this is the revision on screen.
  let revision: number | undefined;
  let findings: DoctorFindingView[] = [];
  // Kinds of finding voted on, so a new list shows thanks instead of asking again.
  const voted = new Set<string>();

  function receive(doctor: Snapshot['doctor']) {
    // The chip shows only while there is something to review; the status panel opens the list either way.
    button.hidden = !doctor?.total;
    stateChanged(Boolean(doctor), doctor?.total ?? 0);
    if (!doctor) {
      // Its tab opens from More actions › Show even while log doctor is off, and then says so.
      if (revision !== undefined || !list.children.length) {
        const open = cardButton('Open setting', 'Open the logline.logDoctor setting', true);
        scope.click(open, () => api.postMessage({ type: 'config', setting: 'logline.logDoctor' }));
        list.replaceChildren(
          infoCard(
            'Log doctor is off',
            'Set logline.logDoctor to security or all to check what your logs contain: secrets and personal data, failures logged below warning, and noisy or oversized log statements.',
            [open],
          ),
        );
      }
      revision = undefined;
      return;
    }
    const total = doctor.total;
    const changed = doctor.findings !== undefined && doctor.revision !== revision;
    if (changed) {
      revision = doctor.revision;
      findings = doctor.findings!;
    }
    count.hidden = !total;
    count.textContent = `${total.toLocaleString()} issue${total === 1 ? '' : 's'}`;
    const warnings = findings.filter((finding) => finding.severity === 'warning').length;
    // Classes, not className: the tab keeps its own classes.
    if (total) button.classList.remove('is-clear');
    else button.classList.add('is-clear');
    if (warnings) button.classList.add('has-warnings');
    else button.classList.remove('has-warnings');
    button.title = total
      ? `Log doctor found ${total.toLocaleString()} problem${total === 1 ? '' : 's'} with log statements${warnings ? `, ${warnings.toLocaleString()} of them warnings` : ''}. Click to review.`
      : 'Log doctor checks what your logs actually contain: secrets and personal data in any source; on matched log statements, failures logged below warning, errors without the exception or a request id, and noisy or oversized statements; and OpenTelemetry spans and metrics against the semantic conventions. Nothing found so far.';
    button.ariaLabel = `Log doctor: ${count.textContent}`;
    if (changed) render(total);
  }

  function render(total: number) {
    if (!total) {
      list.replaceChildren(
        infoCard(
          'No problems found so far',
          'Secrets and personal data are checked in every source. Checks on log statements need log lenses (logline.logLenses) to match events to the statements in your workspace.',
        ),
      );
      return;
    }
    const sections: HTMLElement[] = [];
    for (const group of GROUPS) {
      const items = findings.filter((finding) => group.codes.includes(finding.code));
      if (!items.length) continue;
      const section = create('section', 'doctor-group');
      const heading = create('h4', '', `${group.title} · ${items.length.toLocaleString()}`);
      section.append(heading, ...items.map(item));
      sections.push(section);
    }
    if (total > findings.length) {
      const more = create(
        'p',
        'popover-description',
        `Showing the first ${findings.length.toLocaleString()} of ${total.toLocaleString()} findings. The health report lists them all.`,
      );
      sections.push(more);
    }
    list.replaceChildren(...sections);
  }

  function item(finding: DoctorFindingView): HTMLElement {
    const row = create('div', `doctor-item severity-${finding.severity}`);
    if (finding.file === undefined || finding.line === undefined || finding.siteId === undefined)
      return sourceItem(finding, row);
    const location = create('button', 'doctor-location', siteLabel(finding.file, finding.line));
    location.title = `Open ${finding.file}:${finding.line}`;
    location.dataset.doctorAction = 'open';
    location.dataset.siteId = finding.siteId;
    const message = create('p', 'doctor-message', finding.message);
    const actions = create('div', 'doctor-actions');
    actions.append(
      doctorButton('fix', 'Fix…', DOCTOR_ACTION_TITLES.fix, finding.siteId),
      doctorButton('showEvents', 'Show events', DOCTOR_ACTION_TITLES.showEvents, finding.siteId),
      // Values formatted into text can still be read as fields, with a parsing rule for its lines.
      ...(finding.code === 'unstructured'
        ? [doctorButton('parse', 'Parse its lines…', DOCTOR_ACTION_TITLES.parse, finding.siteId)]
        : []),
      voted.has(finding.code) ? thanks() : feedbackButtons(finding.code),
    );
    row.append(location, message, actions);
    return row;
  }

  // No statement to open or fix: name the source and offer the latest event that carried the value.
  function sourceItem(finding: DoctorFindingView, row: HTMLElement): HTMLElement {
    const location = create('span', 'doctor-location doctor-source', finding.source ?? 'Unknown source');
    const message = create('p', 'doctor-message', finding.message);
    const actions = create('div', 'doctor-actions');
    if (finding.eventId !== undefined) {
      const example = doctorButton(
        'example',
        'Show example',
        'Show the latest event that carried it, with the logs around it',
      );
      example.dataset.eventId = String(finding.eventId);
      actions.append(example);
    }
    if (finding.traceId !== undefined) {
      const trace = doctorButton('trace', 'Show trace', 'Open a trace that shows it');
      trace.dataset.traceId = finding.traceId;
      actions.append(trace);
    }
    actions.append(voted.has(finding.code) ? thanks() : feedbackButtons(finding.code));
    row.append(location, message, actions);
    return row;
  }

  // A vote replaces both buttons with thanks, for every finding of that kind.
  function handleFeedback(event: Event): boolean {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-doctor-feedback]');
    const code = target?.dataset.code;
    if (!target || !code) return false;
    api.postMessage({ type: 'doctorFeedback', code, helpful: target.dataset.doctorFeedback === 'true' });
    voted.add(code);
    for (const other of panel.querySelectorAll<HTMLElement>('.doctor-feedback'))
      if (other.dataset.code === code) other.replaceChildren(thanks());
    return true;
  }
  function thanks(): HTMLElement {
    const text = create('span', 'doctor-thanks', 'Thanks');
    return text;
  }

  // Doctor actions also appear on an open event, so any click on one is handled here.
  function handleAction(event: Event): boolean {
    if (handleFeedback(event)) return true;
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-doctor-action]');
    const action = target?.dataset.doctorAction as PanelAction | undefined;
    if (!target || !action) return false;
    if (action === 'example') {
      showExample(Number(target.dataset.eventId));
      return true;
    }
    if (action === 'trace') {
      showTrace(target.dataset.traceId!);
      return true;
    }
    if (action === 'parse') {
      if (target.dataset.siteId) api.postMessage({ type: 'parserForSite', siteId: target.dataset.siteId });
      return true;
    }
    api.postMessage({
      type: 'doctorAction',
      action,
      ...(target.dataset.siteId ? { siteId: target.dataset.siteId } : {}),
    });
    if (panel.contains(target)) hostActionTaken(action);
    return true;
  }
  scope.click(panel, handleAction);

  return { receive, handleAction, revision: () => revision };
}
