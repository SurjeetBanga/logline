/**
 * User-facing release highlights. Keep this list short and curate it for the
 * guide; the complete history remains available in CHANGELOG.md.
 */
export interface GuideHighlight {
  title: string;
  text: string;
  section: string;
}
export interface GuideRelease {
  version: string;
  date: string;
  highlights: GuideHighlight[];
}

export const GUIDE_RELEASES: GuideRelease[] = [
  {
    version: '1.30.0',
    date: '2026-12-23',
    highlights: [
      {
        title: 'Connections at a glance',
        text: 'The new Connections tab draws each store’s last hour on one clock, with errors in red; choose a line to fill the page at its worst minute. Adding a connection is one page, and Splunk, Azure Monitor, and Azure Pipelines join the list.',
        section: 'connections',
      },
      {
        title: 'Searches that count',
        text: 'End a search in a summary, such as level:error | count by route, and a table with each group’s value and trend takes the place of the rows. Agents can count and measure logs the same way.',
        section: 'search',
      },
      {
        title: 'Alerts without interruptions',
        text: 'Add Alert… watches an error rate, a p95, or a silence. One that fires shows in the status bar item and in Needs attention, and goes away by itself when things recover.',
        section: 'search',
      },
      {
        title: 'See where the time went',
        text: 'A service map of how your services call each other, a flame graph of any trace, and a comparison of two traces that puts the biggest causes first.',
        section: 'traces',
      },
      {
        title: 'Containers, pods, and any terminal',
        text: 'Pick running Docker containers and Kubernetes pods from a list, or pipe a command from any terminal into logline to see its output here.',
        section: 'capture',
      },
      {
        title: 'Share a session',
        text: 'Save what you see as one redacted file that opens in a teammate’s Logline with the same rows, runs, and traces. Nothing is uploaded.',
        section: 'share',
      },
    ],
  },
  {
    version: '1.29.0',
    date: '2026-12-21',
    highlights: [
      {
        title: 'What your agents cost',
        text: 'The status bar’s AI usage item shows what today’s tokens cost at API prices, and its hover adds the last 7 days and this month for Claude Code, Codex, and Copilot. The Agents view draws a bar for each day, and the AI tab prices each session and LLM call.',
        section: 'traces',
      },
      {
        title: 'Plain-text logs, read',
        text: 'Access logs, Django, Rails, Spring Boot, Serilog, syslog, and other common formats now get their time, level, and fields, so status:5xx works on them. For a format of your own, open an event and choose Parse lines like this….',
        section: 'inspect',
      },
      {
        title: 'Fewer rows, same story',
        text: 'Repeated lines fold into one row with a count such as ×37, and Show time since previous row, under View, adds how long after the row before each was logged.',
        section: 'inspect',
      },
      {
        title: 'More to capture',
        text: 'Follow your system log beside your app’s, receive OpenTelemetry over gRPC as well as HTTP, import a HAR file, and keep the headers and bodies of browser requests, redacted, for the origins you choose.',
        section: 'capture',
      },
      {
        title: 'Terminals that could not be read',
        text: 'When PowerShell cannot be captured, Logline says why and leads with the fix for that cause, such as opening PowerShell (Logline), which changes no setting or policy.',
        section: 'capture',
      },
      {
        title: 'Stack traces point at your source',
        text: 'A frame in compiled JavaScript opens the TypeScript line it was built from, through the build’s source map, and so do the editor’s error marks and what agents receive.',
        section: 'inspect',
      },
    ],
  },
  {
    version: '1.28.0',
    date: '2026-12-18',
    highlights: [
      {
        title: 'Update from the Logs panel',
        text: 'When a newer Logline is out, an Update button appears at the top of the Logs panel, even if your editor updates extensions by itself, so a fix reaches you without waiting for the editor’s next check or a reload. It installs the update, then becomes Reload.',
        section: 'settings',
      },
    ],
  },
  {
    version: '1.27.0',
    date: '2026-12-14',
    highlights: [
      {
        title: 'Run, Needs attention, and Agents',
        text: 'The side bar is three VS Code views. Run lists what the workspace can run, with each run’s state and address in place; Needs attention lists the largest error groups with Fix, failing requests, and fixes handed to an agent; Agents shows each agent’s sessions and tokens.',
        section: 'capture',
      },
      {
        title: 'Ask agent',
        text: 'Ask agent leads with tasks to hand an agent, such as Fix errors in view or Why is this slow?, sharing first when nothing is shared. Pick several rows and Send to agent, and follow each fix in the AI tab.',
        section: 'share',
      },
      {
        title: 'Requests from plain logs',
        text: 'The Requests tab lists each operation your app served, such as GET /orders/*, with its count, errors, p50, and p95, from logs that name a method and path or share a request id, with no OpenTelemetry needed.',
        section: 'traces',
      },
      {
        title: 'Follow a value, and mark moments',
        text: 'Right-click a cell and choose Color by this value to tint every row with it. Add marker, or m, draws a divider at the current time, and saving a file or running something again adds one.',
        section: 'search',
      },
    ],
  },
  {
    version: '1.26.0',
    date: '2026-12-08',
    highlights: [
      {
        title: 'Fix an error, and see it proven',
        text: 'Fix, in the Overview or beside any error, hands it to Copilot or opens a new Claude Code or Codex session with it. Logline follows the fix: the files the agent changes, the run it starts again by itself, and Fixed or Not fixed, with Review or Send back.',
        section: 'share',
      },
      {
        title: 'Run your app from the Overview',
        text: 'The Overview’s Run section starts your package.json scripts, launch configurations, tasks, and compose services with their logs captured, and shows each run’s state, errors, and local address, with Restart and Stop.',
        section: 'capture',
      },
      {
        title: 'Your app’s errors and requests at a glance',
        text: 'The Overview lists the largest groups of errors, each with Fix, and the requests your app served, grouped like GET /orders/*, with their status, count, and duration. Agent sessions stay under AI usage.',
        section: 'capture',
      },
      {
        title: 'Search by level',
        text: 'level:>=error finds errors and fatals, and level:<warn the quieter levels, counting warning and critical as the same levels.',
        section: 'search',
      },
    ],
  },
  {
    version: '1.25.0',
    date: '2026-12-07',
    highlights: [
      {
        title: 'Logs beside your code',
        text: 'Logline: Open Logs in Side Bar puts the Logs in the secondary side bar, next to your editor (VS Code 1.104 or later), and Open Logs in New Tab opens them in an editor tab. Show Logs then opens them where you put them.',
        section: 'settings',
      },
      {
        title: 'An overview in the Activity Bar',
        text: 'The Logline icon in the Activity Bar opens an Overview of the window: what is captured and what needs attention, every source grouped by kind with a stop button, Add logs, and the tokens and sessions of your AI agents.',
        section: 'capture',
      },
      {
        title: 'Highlight and pin rows',
        text: 'Highlights colors the rows that match a search, in one of six colors, without hiding any. Pin in the inspector, or p on a row, keeps an event in a strip above the table whatever the filter or page.',
        section: 'search',
      },
      {
        title: 'Watch a saved search',
        text: 'The eye beside a saved search counts the new logs that match it in the status bar, and a notification says so while the Logs panel is hidden.',
        section: 'search',
      },
    ],
  },
  {
    version: '1.24.0',
    date: '2026-11-30',
    highlights: [
      {
        title: 'Chart any search over time',
        text: '+ Series in Analyze charts a search, or the average, p95, or largest value of a numeric field such as durationMs, under the volume chart with its spikes marked. Chart over time does it in one click from a pattern, a status code, a field value, the search box, or the inspector.',
        section: 'inspect',
      },
      {
        title: 'See what sets errors apart',
        text: 'Analyze lists the values far more common among errors than in the other logs, such as region = eu-west on 92% of errors, and a Requests table gives each route its count, error rate, and p50 and p95 latency.',
        section: 'inspect',
      },
      {
        title: 'Zoom into a spike',
        text: 'Drag across the volume chart to zoom into that window, or to compare it with the rest. A crosshair reads both charts at once, gaps where the logs went silent are marked, and every list expands, filters, sorts, and copies as Markdown or CSV.',
        section: 'inspect',
      },
      {
        title: 'Know why a terminal stays silent',
        text: 'When capture is on but a terminal’s shell integration did not start, as with a restricted PowerShell or Command Prompt, the empty Logs panel says which terminal and why, with Run a command to capture it anyway.',
        section: 'capture',
      },
    ],
  },
  {
    version: '1.23.0',
    date: '2026-11-27',
    highlights: [
      {
        title: 'Hand an error to your agent',
        text: 'Investigate, on an error group in Analyze, an open error, or its mark in the editor, gives Copilot, Claude Code, or Codex the event to start from and asks it to find the cause, fix it, and confirm with fresh logs. Logline then says Fixed locally or Still failing.',
        section: 'share',
      },
      {
        title: 'Your code shows what happened',
        text: 'The line that raised a captured error, and a test that failed locally or in CI, is marked in the editor, and each log statement shows what it logged last at the end of its line. Stopped on an exception, the debugger’s locals are recorded beside the logs, redacted.',
        section: 'inspect',
      },
      {
        title: 'Terminals, agents, and CI with no setup',
        text: 'Terminal capture is on by default on this machine. Show Agent Sessions puts what Claude Code, Codex, and Copilot did beside your app’s logs, and a GitHub Actions or GitLab CI connection searches the jobs that failed in CI.',
        section: 'capture',
      },
    ],
  },
  {
    version: '1.22.0',
    date: '2026-11-23',
    highlights: [
      {
        title: 'Every span’s details in the waterfall',
        text: 'Click a span in a trace’s waterfall to open its service, duration and self time, every attribute, and its events beneath it. Show this span’s logs filters Logs to it, and Traces and Analyze stay current as spans and logs arrive.',
        section: 'traces',
      },
      {
        title: 'Know when your agent cannot see your logs',
        text: 'When Claude Code, Codex, Cursor, or another agent starts Logline in a folder no window has open, the window says so, naming the agent and the folder. An editor that does not fill in the agent’s folder now reaches the only window running Logline.',
        section: 'share',
      },
      {
        title: 'Capture that says why it cannot',
        text: 'A terminal without shell integration, such as Command Prompt or a restricted PowerShell, is counted and explained, with Run Command to capture without it. Running a program or tests, such as python app.py or npm test, now offers capture too.',
        section: 'capture',
      },
    ],
  },
  {
    version: '1.21.0',
    date: '2026-11-15',
    highlights: [
      {
        title: 'An inspector beside the list',
        text: 'Click anywhere in a row to open the event beside the table, with its fields, exceptions, and actions, while live logs keep arriving. Up and Down move between events, and Escape closes it. Traces and AI calls open there too.',
        section: 'inspect',
      },
      {
        title: 'Your app in the browser',
        text: 'Open a browser…, in the Sources rail’s + menu, opens your app in Chrome, Edge, Chromium, or Brave and puts its console, uncaught errors, and requests beside your server logs. status:5xx finds the failed request and the server error behind it in one search.',
        section: 'capture',
      },
      {
        title: 'Set up for your agent in one step',
        text: 'Logline: Set Up for My Agent turns on terminal capture, shares what Logline captures, and connects the agent in your editor, whether Cursor, Windsurf, Kiro, Claude Code, Codex, or Copilot.',
        section: 'share',
      },
    ],
  },
  {
    version: '1.20.0',
    date: '2026-11-05',
    highlights: [
      {
        title: 'The welcome is back',
        text: 'New installs see the first-run welcome again, with its tour and quick starts, and installing Logline opens the Logs panel once so it is seen.',
        section: 'capture',
      },
      {
        title: 'Update from the Logs panel',
        text: 'If your editor does not update extensions automatically, an Update button appears at the top of the Logs panel when a new version is out. It installs the update, then becomes Reload.',
        section: 'settings',
      },
      {
        title: 'Tighter redaction',
        text: 'Redaction hides a whole object or array under a sensitive key, and redacted exports keep long IDs exact. Imported files get their levels the way a followed file does.',
        section: 'settings',
      },
    ],
  },
  {
    version: '1.19.0',
    date: '2026-11-01',
    highlights: [
      {
        title: 'Four more log stores',
        text: 'Search and tail CloudWatch Logs, Grafana Loki, Elasticsearch and OpenSearch, and Google Cloud Logging next to your local runs. Add one with Add connection, or type a query in the store’s own syntax.',
        section: 'connections',
      },
      {
        title: 'Tell us what to build',
        text: 'More actions → Suggest a feature or Vote on what’s next opens a short form in the panel. Logline now also sends anonymous usage counts, never log content, searches, paths, or names. It follows VS Code’s telemetry setting; logline.telemetry.enabled turns it off.',
        section: 'settings',
      },
      {
        title: 'Ask Copilot works again',
        text: 'Ask Copilot and Fix with Copilot open the Copilot built into current VS Code, and value suggestions after field: keep up while logs stream in.',
        section: 'share',
      },
    ],
  },
  {
    version: '1.18.0',
    date: '2026-10-26',
    highlights: [
      {
        title: 'Faster Datadog',
        text: 'A Datadog search shows its newest logs as soon as they arrive, fetches 1,000 by default (logline.datadogMaxRows), and says how long Datadog and Logline each took. Run again while one is running to replace it.',
        section: 'connections',
      },
      {
        title: 'Tail one service',
        text: 'Choose a service in the Service list next to the range, then press Tail. A tail reads as often as your Datadog rate limit allows, and Tail this filter follows a changed filter.',
        section: 'connections',
      },
      {
        title: 'Search like Datadog',
        text: 'source:, tags such as env:prod, and * wildcards work as they do in Datadog, or press Datadog syntax to send a query exactly as typed. Remove on a run clears it and its logs.',
        section: 'connections',
      },
    ],
  },
  {
    version: '1.17.0',
    date: '2026-10-25',
    highlights: [
      {
        title: 'Add a connection in one form',
        text: 'Add Connection opens a Connection tab in the Logs panel that walks through four steps one at a time: choose the service or database, test it, pick the log table with a preview of its rows, and name it. Nothing is saved until you add it.',
        section: 'connections',
      },
      {
        title: 'Edit a connection',
        text: 'Edit on a connection opens the same form filled in, to rename it, sign in again, or map another table. Its saved password stays while it points at the same server, and its runs stay with it.',
        section: 'connections',
      },
      {
        title: 'A rail as wide as you like',
        text: 'Drag the right edge of the Sources rail, or focus it and press Left or Right; Compare, Traces, and Metrics use the same width.',
        section: 'capture',
      },
    ],
  },
  {
    version: '1.16.0',
    date: '2026-10-24',
    highlights: [
      {
        title: 'Production logs next to your local run',
        text: 'Add a connection to search and tail Datadog, Postgres, MySQL and Aurora (with AWS IAM sign-in), MongoDB, or SQLite logs from the Sources rail, read-only.',
        section: 'connections',
      },
      {
        title: 'Is it fixed? Compare tells you',
        text: 'Compare lines production errors up with your newest local runs and marks each Reproduced, Fixed locally, Not seen locally, or New. Agents you allow can fetch and compare too.',
        section: 'compare',
      },
      {
        title: 'A panel built around your sources',
        text: 'The Sources rail lists every run and connection with Run, Stop, and Remove; Share with agent opens a panel of what agents read; and a one-minute tour shows you around.',
        section: 'capture',
      },
      {
        title: 'Faster with big logs',
        text: 'Logs are parsed and kept about a third faster, so a million-line import takes about 2 seconds, and Analyze, sorting while logs stream in, and autocomplete are faster too.',
        section: 'settings',
      },
    ],
  },
  {
    version: '1.15.0',
    date: '2026-10-16',
    highlights: [
      {
        title: 'See what your app asks the model',
        text: 'The AI calls tab lists LLM calls, tool executions, and agent runs from OpenTelemetry GenAI spans, with tokens, cache share, p95 latency, and each call’s conversation and tool results.',
        section: 'inspect',
      },
      {
        title: 'AI calls in traces and for agents',
        text: 'GenAI spans in the trace waterfall carry a token chip that opens the call, and agents read the same calls with logline_get_ai_calls, redacted.',
        section: 'share',
      },
      {
        title: 'Every view is a tab',
        text: 'Analyze, Traces, AI calls, and Metrics are tabs next to Logs, and terminal capture moved to the status bar at the bottom of the panel.',
        section: 'capture',
      },
    ],
  },
  {
    version: '1.14.0',
    date: '2026-10-10',
    highlights: [
      {
        title: 'Logs from your changes',
        text: 'My changes, next to the level filter, shows only logs from code you changed since the last commit, and combines with any search, such as level:error for the errors your edits caused.',
        section: 'search',
      },
      {
        title: 'Where a slow request spends its time',
        text: "The trace waterfall shows each span's self time and ranks the hotspots, log lenses show p50 and p95 durations, and Metrics lists OpenTelemetry metrics with their trends.",
        section: 'inspect',
      },
      {
        title: 'Agent skills and Show Status',
        text: 'Connect Claude Code or Codex also installs skills to verify a change, triage errors, and explain a slow request. Logline: Show Status lists what is on, off, or broken, with the fix for each.',
        section: 'share',
      },
    ],
  },
  {
    version: '1.13.0',
    date: '2026-10-04',
    highlights: [
      {
        title: 'Newest logs on top',
        text: 'New logs appear at the top. Scroll down to read and Live pauses so rows stay put; scroll back to the top to resume. Set logline.newestFirst to false for terminal order.',
        section: 'inspect',
      },
      {
        title: 'Analyze, then click through',
        text: 'Analyze opens with error rate and p95 latency, adds top values of fields like service and path, and every bar, value, pattern, and error group filters your logs to it.',
        section: 'analyze',
      },
      {
        title: 'Log doctor finds more',
        text: 'Log doctor flags failures logged at info, errors without a request id, and oversized events, and finds secrets and personal data in output from libraries, imports, and terminals too.',
        section: 'inspect',
      },
    ],
  },
  {
    version: '1.12.0',
    date: '2026-10-04',
    highlights: [
      {
        title: 'Share with Claude Code and Codex',
        text: "Run Logline: Connect Claude Code or Codex once. The agent then reads the logs you share through Logline's MCP server, with the same read-only tools and redaction as Copilot, and Stop sharing cuts it off too.",
        section: 'inspect',
      },
      {
        title: 'See who is reading',
        text: 'While sharing, the status line names the agents that read your logs, and stopping cuts every agent off at once, including waits in progress.',
        section: 'inspect',
      },
      {
        title: 'Cleaner Traces and runs',
        text: 'The Traces list gives operations room to read, and the run picker names every run by its command or task instead of an id.',
        section: 'inspect',
      },
    ],
  },
  {
    version: '1.11.0',
    date: '2026-10-03',
    highlights: [
      {
        title: 'See what each event links to',
        text: 'Rows show icons for their trace, the log statement behind them, and log doctor findings. Hover a row for Surrounding logs and Break here, and expand an event for every action, with unavailable ones explaining why.',
        section: 'inspect',
      },
      {
        title: 'Log issues next to your logs',
        text: 'Log issues lists what log doctor found, such as secrets, missing exceptions, and noisy statements, with Fix… to open the statement and its quick fixes and Show events to filter the table.',
        section: 'inspect',
      },
      {
        title: 'Faster in large workspaces',
        text: 'Log lenses match statements by their rarest word and subtract evicted events instead of recounting, so big repositories and full retention no longer slow the editor.',
        section: 'inspect',
      },
    ],
  },
  {
    version: '1.10.0',
    date: '2026-10-03',
    highlights: [
      {
        title: 'Capture more of your runs',
        text: 'Debug sessions, followed log files, and Docker Compose or Kubernetes output become sources, with one source per service and plain-text stack traces joined into one event.',
        section: 'capture',
      },
      {
        title: 'Follow requests across services',
        text: 'Start the local OpenTelemetry receiver, browse recent requests in the Traces list, and open a waterfall with every span and log of a trace.',
        section: 'inspect',
      },
      {
        title: 'Logs in your editor',
        text: 'Log lenses show live hits above logging calls, Break here on an event stops the debugger on a statement, and log doctor reports secrets, personal data, and missing exceptions in the Problems panel.',
        section: 'inspect',
      },
    ],
  },
  {
    version: '1.9.0',
    date: '2026-09-17',
    highlights: [
      {
        title: 'Scope sources and runs together',
        text: 'Use one accessible picker with Sources and Runs tabs to filter by server, task, terminal, imported source, or one command execution.',
        section: 'capture',
      },
      {
        title: 'Stop one active run',
        text: 'The Runs tab offers inline Stop actions for Logline-owned processes and VS Code tasks while externally captured terminal commands stay observe-only.',
        section: 'capture',
      },
      {
        title: 'Capture terminals more reliably',
        text: 'Already-open terminals are ready for their next command, completed empty runs are cleaned up, and the toolbar clearly shows Off, On, Capturing…, or Needs attention.',
        section: 'capture',
      },
    ],
  },
  {
    version: '1.8.0',
    date: '2026-09-15',
    highlights: [
      {
        title: 'Capture the terminal you already use',
        text: 'Turn Terminal capture: On once and run commands normally; new shell-integrated terminal output becomes searchable in Logs, with plain text shown as Unclassified when no level is marked.',
        section: 'capture',
      },
      {
        title: 'Share with agent',
        text: 'Confirm once to share retained sources and new runs in this window. Results are always redacted, but may still contain sensitive information. Choose specific runs from More actions to limit access.',
        section: 'share',
      },
      {
        title: 'Keep using your existing agent chat',
        text: 'While sharing, the button reads Stop sharing and the status bar says what is shared. Ask Copilot to check the logs through read-only Logline tools, share an expanded event’s exact run, and press Stop sharing when done.',
        section: 'share',
      },
    ],
  },
  {
    version: '1.7.0',
    date: '2026-09-14',
    highlights: [
      {
        title: 'A visual quick reference',
        text: 'See capture, search, inspection, analysis, sharing, and retention at a glance with compact UI previews.',
        section: 'capture',
      },
      {
        title: 'Search chips stay in context',
        text: 'Applied terms become editable, removable chips; autocomplete, cell filters, and saved searches keep the active server and level selection together.',
        section: 'search',
      },
      {
        title: 'Safer inspection and exports',
        text: 'Browse-mode inspection, streaming exports, and redaction preserve context as logs change.',
        section: 'share',
      },
    ],
  },
  {
    version: '1.6.0',
    date: '2026-09-14',
    highlights: [
      {
        title: 'Faster, safer exports',
        text: 'Large JSON, JSONL, and CSV exports now stream in cancellable batches, with redaction and staged writes.',
        section: 'share',
      },
      {
        title: 'Search suggestions stay in context',
        text: "Autocomplete keeps your query prefix, escapes suggested values, and uses the selected source's index.",
        section: 'search',
      },
      {
        title: 'Inspect without losing your place',
        text: 'Changing filters, paging, sorting, or columns while inspecting an event returns cleanly to Browse mode.',
        section: 'inspect',
      },
    ],
  },
];
