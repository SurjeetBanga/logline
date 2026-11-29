import type { Snapshot, UpdateStatus } from '../protocol/messages';
import { setLabel, type Elements } from './dom';
import type { EventScope } from './event-scope';
import type { createPopovers } from './popovers';
import type { WebviewApi } from './types';

// Host status texts that say nothing new; the status bar shows only the others, such as a failure.
const STEADY_STATUS = new Set(['', 'Ready', 'Running', 'Idle', 'Stopped']);
const MIB = 1048576;

/**
 * The status bar and its status panel: the OpenTelemetry receiver, terminal capture, sharing with
 * agents, log doctor's count, and how much memory the logs use, each with its switch.
 */
export function createStatusBar(
  elements: Elements,
  api: WebviewApi,
  scope: EventScope,
  numberFormat: Intl.NumberFormat,
  sharePanel: { open(): void; update(data: Snapshot): void },
  createPopover: ReturnType<typeof createPopovers>['createPopover'],
  openIssues: () => void,
) {
  let otlpRunning = false;
  let otlpEndpoint: string | undefined;

  scope.listen(elements.captureToggle, 'click', () => {
    const enabled = elements.captureToggle.getAttribute('aria-pressed') !== 'true';
    api.postMessage({ type: 'toggleTerminalCapture', enabled });
  });
  scope.listen(elements.shareScope, 'click', (event) => {
    event.stopPropagation();
    sharePanel.open();
  });
  // The status panel: what is running, each with its switch, and how much memory the logs use.
  const statusPanel = createPopover(
    elements.statusIcon.closest<HTMLElement>('.popover-container')!,
    elements.statusIcon,
    elements.statusPanel,
  );
  scope.listen(elements.counts, 'click', (event) => {
    event.stopPropagation();
    statusPanel.open();
  });
  scope.listen(elements.statusCapture, 'click', () =>
    api.postMessage({
      type: 'toggleTerminalCapture',
      enabled: elements.captureToggle.getAttribute('aria-pressed') !== 'true',
    }),
  );
  scope.listen(elements.statusOtlp, 'click', () => api.postMessage({ type: 'toggleOtlp', enabled: !otlpRunning }));
  scope.listen(elements.statusAgents, 'click', (event) => {
    event.stopPropagation();
    sharePanel.open();
  });
  scope.listen(elements.statusIssues, 'click', () => {
    statusPanel.close();
    openIssues();
  });
  scope.listen(elements.issuesChip, 'click', () => openIssues());
  scope.listen(elements.statusTroubleshoot, 'click', () => {
    statusPanel.close();
    api.postMessage({ type: 'showStatus' });
  });
  scope.listen(elements.updateButton, 'click', () => api.postMessage({ type: 'installUpdate' }));
  scope.listen(elements.memorySettings, 'click', () =>
    api.postMessage({ type: 'config', setting: 'logline.maxMemoryMb' }),
  );
  scope.listen(elements.otlpStatus, 'click', () => api.postMessage({ type: 'toggleOtlp', enabled: !otlpRunning }));

  /** The receiver's chip and switch; true when it started or stopped with this snapshot. */
  function receiveOtlp(data: Snapshot): boolean {
    const receiverWasRunning = otlpRunning;
    otlpRunning = data.otlp?.running === true;
    otlpEndpoint = data.otlp?.endpoint;
    // The receiver's chip shows only while it runs or has failed; the status panel starts and stops it.
    elements.otlpStatus.hidden = !otlpRunning && !data.otlp?.error;
    elements.statusOtlpText.textContent = otlpRunning
      ? `On · ${data.otlp?.endpoint?.replace(/^https?:\/\//, '') ?? 'localhost'}${data.otlp?.error ? ` · ${data.otlp.error}` : ''}`
      : (data.otlp?.error ?? 'Off');
    elements.statusOtlp.textContent = otlpRunning ? 'Stop' : 'Start';
    elements.railAddOtlp.hidden = otlpRunning;
    elements.railAddAgents.hidden = !data.agentSessionsOffer;
    elements.otlpStatus.setAttribute('aria-pressed', String(otlpRunning));
    elements.otlpStatus.textContent = otlpRunning
      ? `OpenTelemetry ${data.otlp?.endpoint?.replace(/^https?:\/\//, '') ?? ''}`.trim()
      : 'OpenTelemetry off';
    elements.otlpStatus.title = otlpRunning
      ? `Receiving OpenTelemetry logs, traces, and metrics on ${data.otlp?.endpoint ?? 'localhost'}${data.otlp?.error ? ` (${data.otlp.error})` : ''}. Click to stop the receiver.`
      : 'Receive OpenTelemetry logs, traces, and metrics from instrumented apps on this machine. Click to start the receiver.';
    return otlpRunning !== receiverWasRunning;
  }

  /** The host's status, terminal capture, sharing with agents, and memory, from a snapshot of the current logs. */
  function render(data: Snapshot): void {
    // The OpenTelemetry chip already shows where the receiver listens.
    elements.status.textContent =
      otlpRunning && data.status.startsWith('OpenTelemetry receiver on') ? 'Ready' : data.status;
    // Only news is shown: a steady state is already visible in the rail and the chips.
    elements.status.hidden = STEADY_STATUS.has(elements.status.textContent);
    setLabel(
      elements.captureToggle,
      data.captureStatus?.state === 'capturing'
        ? 'Capturing…'
        : data.captureStatus?.state === 'attention'
          ? 'Capture needs attention'
          : data.captureTerminals
            ? 'Capture on'
            : 'Capture off',
    );
    elements.captureToggle.setAttribute('aria-pressed', String(data.captureTerminals));
    elements.statusCaptureText.textContent =
      data.captureStatus?.state === 'capturing'
        ? 'Capturing…'
        : data.captureStatus?.state === 'attention'
          ? 'Needs attention'
          : data.captureTerminals
            ? 'On'
            : 'Off';
    elements.statusCapture.textContent = data.captureTerminals ? 'Turn off' : 'Turn on';
    elements.captureToggle.title =
      data.captureStatus?.detail ||
      (data.captureTerminals
        ? 'Terminal capture is on. Click to turn it off.'
        : 'Terminal capture is off. Click to turn it on.');
    const sharing = data.agentSharing?.active;
    sharePanel.update(data);
    const sharedRuns = sharing
      ? data.agentSharing.sources.reduce((sum, source) => sum + (source.runs?.length ?? source.sessions), 0)
      : 0;
    const sharingAll = sharing && data.agentSharing.scope === 'all';
    // While sharing, the button says what pressing it does; the status bar says what is shared.
    setLabel(elements.shareAgent, sharing ? 'Stop sharing' : 'Share with agent');
    elements.shareAgent.setAttribute('aria-pressed', String(Boolean(sharing)));
    elements.shareAgent.title = sharing
      ? sharingAll
        ? 'Existing and new captured logs are available to agents in this window: Copilot, and Claude Code or Codex if connected. Click to stop sharing.'
        : `${sharedRuns} selected command run${sharedRuns === 1 ? '' : 's'} available to agents in this window. Click to stop sharing.`
      : 'Share existing and new captured logs with Copilot, Claude Code, Codex, or other connected agents until stopped';
    elements.shareScope.hidden = !sharing;
    // Which MCP clients are reading, so sharing never happens unnoticed.
    const readers = sharing && data.agentClients?.length ? ` · read by ${data.agentClients.join(', ')}` : '';
    elements.shareScope.textContent =
      (sharingAll ? 'Sharing all runs' : sharing ? `Sharing ${sharedRuns} run${sharedRuns === 1 ? '' : 's'}` : '') +
      readers;
    elements.shareScope.title = sharingAll
      ? 'Agents can read existing and new runs in this window, redacted, until you stop sharing.'
      : sharing
        ? `Agents can read ${sharedRuns} selected run${sharedRuns === 1 ? '' : 's'} in this window, redacted, until you stop sharing. Later commands are not included.`
        : '';
    elements.statusAgentsText.textContent = sharing ? elements.shareScope.textContent : 'Not sharing';
  }

  /** The memory chip: a meter and how much is kept, with every count in its panel. */
  function renderMemory(data: Snapshot): void {
    const number = (value: number) => numberFormat.format(value);
    const used = data.bytes / MIB;
    const budget = Number.isFinite(data.maxBytes) && data.maxBytes > 0 ? data.maxBytes / MIB : undefined;
    const share = budget ? Math.min(1, used / budget) : 0;
    elements.memoryFill.style.width = `${Math.round(share * 100)}%`;
    elements.memoryFill.classList[share >= 0.9 ? 'add' : 'remove']('full');
    const memory = `${used.toFixed(used < 10 ? 1 : 0)} / ${budget ? budget.toFixed(0) : '?'} MiB`;
    elements.memoryText.textContent = memory;
    // The meter shows in the status bar only as the budget fills; the status panel always has it.
    elements.counts.hidden = share < 0.8;
    elements.counts.title = `${number(data.retained)} logs kept, using ${memory}. Click for details.`;
    elements.memorySummary.textContent = `${memory} of memory for ${number(data.retained)} logs. The oldest go first when it fills.`;
    const rows: [string, string][] = [
      ['Received', number(data.total)],
      ['Kept', number(data.retained)],
      ['Discarded, oldest first', number(data.discarded)],
      ['Lines cut short', number(data.truncated)],
      ...(data.persistDropped ? [['Disk writes skipped', number(data.persistDropped)] as [string, string]] : []),
    ];
    elements.memoryDetails.replaceChildren(
      ...rows.flatMap(([label, value]) => {
        const term = document.createElement('dt');
        term.textContent = label;
        const detail = document.createElement('dd');
        detail.textContent = value;
        return [term, detail];
      }),
    );
  }

  /** Log doctor's row in the status panel, shown while it is on. */
  function issues(enabled: boolean, total: number): void {
    elements.statusIssuesRow.hidden = !enabled;
    elements.statusIssuesText.textContent = total
      ? `${numberFormat.format(total)} problem${total === 1 ? '' : 's'} with log statements`
      : 'No problems found so far';
  }

  function updateUpdateButton(update: UpdateStatus | undefined): void {
    const button = elements.updateButton;
    button.hidden = !update;
    if (!update) return;
    button.disabled = update.state === 'installing';
    button.textContent =
      update.state === 'available' ? 'Update' : update.state === 'installing' ? 'Updating…' : 'Reload';
    button.title =
      update.state === 'ready'
        ? `Reload the window to use Logline ${update.version}`
        : `Update Logline to ${update.version}`;
  }

  /** Whether the OpenTelemetry receiver runs, and where. */
  const receiver = () => ({ running: otlpRunning, endpoint: otlpEndpoint });
  // A tuple, not an object: the minified panel script keeps property names, and the viewer names these.
  return [statusPanel, receiveOtlp, render, renderMemory, issues, updateUpdateButton, receiver] as const;
}
