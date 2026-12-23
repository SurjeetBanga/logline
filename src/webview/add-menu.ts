import { icon } from './search/source-rail';
import { create } from './dom';

/** The Add logs menu's items: id, icon, label, description, and a tooltip when the description is not enough. */
const ITEMS: (readonly [string, string, string, string, string?])[] = [
  ['railAddRun', 'terminal', 'Run a command…', 'Capture a terminal command and its output'],
  ['manage', 'servers', 'Manage servers…', 'Start, stop, and watch dev servers'],
  ['railAddFile', 'file', 'Follow a log file…', 'Tail a file as it grows'],
  ['railAddSystem', 'system', 'Follow a system log…', 'Event Log, journald, or the macOS log'],
  ['railAddDocker', 'container', 'Follow a Docker container…', 'Pick from the containers running now'],
  ['railAddKubernetes', 'container', 'Follow Kubernetes pods…', 'Pick pods, or a label they share'],
  ['openBrowser', 'browser', 'Open a browser…', 'Capture console and network from a page'],
  ['railAddOtlp', 'otel', 'Receive OpenTelemetry', 'Accept logs, traces, and metrics on a local port'],
  [
    'railAddAgents',
    'agent',
    'Show agent sessions…',
    'Read Claude Code, Codex, and Copilot session logs',
    'Each prompt, tool call, and reply as logs. Read on this machine only.',
  ],
  ['import', 'import', 'Import logs…', 'Open a saved log file or export'],
  ['railAddService', 'cloud', 'Log service…', 'Datadog, Splunk, CloudWatch, Loki, Azure'],
  ['railAddCi', 'ci', 'CI system…', 'GitHub Actions, GitLab CI, Azure Pipelines'],
  ['railAddDatabase', 'database', 'Query a database…', 'Postgres, MySQL, MongoDB, SQLite, Elasticsearch'],
];

/** Fills the Add logs menu, in two groups, before the panel looks its items up by id. */
export function buildAddMenu(): void {
  const menu = document.getElementById('railAddMenu')!;
  ITEMS.forEach(([id, glyph, label, description, title], index) => {
    // The Remote group starts at Log service.
    if (index === 0 || id === 'railAddService') {
      if (index) menu.append(Object.assign(create('div', 'menu-separator'), { role: 'separator' }));
      menu.append(
        Object.assign(create('div', 'menu-group-label', index ? 'Remote' : 'On this machine'), {
          role: 'presentation',
        }),
      );
    }
    const item = create('button', 'menu-item-described');
    item.id = id;
    item.role = 'menuitem';
    item.tabIndex = -1;
    if (title) item.title = title;
    // Offered by the status bar's data, so hidden until then.
    item.hidden = id === 'railAddAgents';
    const text = create('span', 'menu-item-text');
    text.append(create('span', 'menu-item-label', label), create('span', 'menu-item-desc', description));
    const svg = icon(glyph, 15);
    svg.setAttribute('class', 'menu-item-icon');
    item.append(svg, text);
    menu.append(item);
  });
}
