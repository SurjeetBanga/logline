import type { GuideStatus } from '../../protocol/messages';
import { GUIDE_RELEASES } from './guide-releases';

/**
 * A card in the guide: what a feature does and where to find it. `target` is
 * the id of the Logs panel control that Show me points at (a test keeps it in
 * step with the panel); `fallback` is shown instead while the target is hidden,
 * such as a connection's controls before a connection is selected. A card can
 * instead run a command or open a setting.
 */
export interface GuideCard {
  section: string;
  title: string;
  /** Where to find it, outermost first, such as ['Status bar', 'Capture']. */
  where: string[];
  text: string;
  example?: string;
  target?: string;
  fallback?: string;
  command?: string;
  setting?: string;
  /** A heading in docs/usage.md, by its anchor. */
  docs?: string;
}

export interface GuideSection {
  id: string;
  title: string;
  summary: string;
  /** Marked New in the guide's sidebar. */
  isNew?: boolean;
}

export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: 'capture',
    title: 'Capture',
    summary: 'Bring a terminal, command, task, debug session, or app into the Logs panel.',
    isNew: true,
  },
  {
    id: 'connections',
    title: 'Connections',
    summary:
      'Search production logs in Datadog, CloudWatch, Loki, Splunk, Elasticsearch, Cloud Logging, Azure Monitor, GitHub Actions, GitLab CI, Azure Pipelines, Postgres, MySQL and Aurora, MongoDB, or SQLite next to your local runs. Every connection is read-only.',
    isNew: true,
  },
  { id: 'search', title: 'Search', summary: 'Turn a noisy stream into the few events you need.', isNew: true },
  {
    id: 'inspect',
    title: 'Inspect and analyze',
    summary: 'Move from a row to the story around it, and see the patterns in what is retained.',
  },
  {
    id: 'traces',
    title: 'Requests and AI calls',
    summary: 'See the requests your app served and follow one across services, and read what it asks the model.',
    isNew: true,
  },
  {
    id: 'compare',
    title: 'Compare with production',
    summary: 'See whether your local run reproduces a production failure, and whether your fix removes it.',
  },
  {
    id: 'share',
    title: 'Ask agents',
    summary: 'Hand Copilot, Claude Code, or Codex a task, and let them read what you choose, redacted and read-only.',
    isNew: true,
  },
  {
    id: 'settings',
    title: 'Settings and memory',
    summary: 'Keep memory bounded, redact what you export, and see what Logline is doing.',
  },
];

export const GUIDE_CARDS: GuideCard[] = [
  {
    section: 'capture',
    title: 'Capture your terminal',
    where: ['Status bar', 'Capture'],
    text: 'Run commands as usual in a VS Code terminal, and their output becomes searchable here. Capture is on by default on this machine and off on a remote host; Capture in the status bar turns it on and off. When a terminal cannot be read, the empty panel says why and leads with the fix, such as the PowerShell (Logline) terminal profile.',
    example: 'npm test',
    target: 'captureToggle',
    docs: 'capture-and-live-tail',
  },
  {
    section: 'capture',
    title: 'The Logline side bar',
    where: ['Activity Bar', 'Logline'],
    text: 'Three views beside your code. Run starts what the workspace can run and shows each run in place. Needs attention lists the fixes handed to an agent, the largest groups of errors, each one click from its logs or from Fix, failing requests, and what in Logline needs you. Agents shows each agent’s tokens today and its sessions in this workspace.',
    docs: 'where-the-logs-open',
  },
  {
    section: 'capture',
    title: 'Run your app from the side bar',
    where: ['Logline side bar', 'Run'],
    text: 'Starts what the workspace can run, its package.json scripts, launch configurations, tasks, compose services, and saved servers, with its logs captured and no shell integration needed. Each line shows its newest run in place: whether it runs, how it ended, and its local address, with Open in Browser, Restart or Run Again, and Stop.',
    docs: 'where-the-logs-open',
  },
  {
    section: 'capture',
    title: 'Run a command',
    where: ['Command Palette', 'Logline: Run Command'],
    text: 'Start a long-running process and stream its stdout and stderr into Logs.',
    example: 'npm run dev',
    command: 'logline.runCommand',
  },
  {
    section: 'capture',
    title: 'Your sources and runs',
    where: ['Sources rail'],
    text: 'Click a source to see only its logs; its runs appear beneath it. Point at one to run it again, stop it, or remove it with its logs.',
    target: 'sourceRail',
  },
  {
    section: 'capture',
    title: 'Save server commands',
    where: ['Sources rail', 'Add logs', 'Manage servers…'],
    text: 'Save a label, command, working directory, and environment, with optional auto-start or JSON-only output.',
    example: 'jsonOnly: true',
    target: 'manage',
  },
  {
    section: 'capture',
    title: 'Capture a VS Code task',
    where: ['Command Palette', 'Logline: Convert VS Code Task to Logline'],
    text: 'Convert shell, process, launch, or terminal tasks while keeping their dependencies.',
    example: '"type": "logline"',
    command: 'logline.convertTask',
  },
  {
    section: 'capture',
    title: 'Debug sessions',
    where: ['Run and Debug', 'F5'],
    text: 'Debug Console output from every debugger streams in as its own source, and each restart is a new run. When the debugger stops on an exception, the exception and your frames’ locals are recorded, redacted.',
    example: 'logline.captureDebugSessions',
    setting: 'logline.captureDebugSessions',
  },
  {
    section: 'capture',
    title: 'Follow a file, Compose, or Kubernetes',
    where: ['Command Palette', 'Logline: Follow Log File'],
    text: 'Tail a log file like tail -F, or a Docker Compose project. Add logs also picks running Docker containers and Kubernetes pods. Compose and kubectl logs --prefix output becomes one source per service.',
    example: 'kubectl logs --prefix',
    command: 'logline.followFile',
  },
  {
    section: 'capture',
    title: 'Pipe from any terminal',
    where: ['Command Palette', 'Logline: Set Up the Command-Line Pipe'],
    text: 'Set it up once, then pipe a command into logline from any terminal, one outside the editor included. Its output is still printed, and shows as a source in the window that has the folder open.',
    example: 'npm run dev 2>&1 | logline --name api',
    command: 'logline.setUpPipe',
    docs: 'command-line-pipe',
  },
  {
    section: 'capture',
    title: 'Follow your system log',
    where: ['Sources rail', '+', 'Follow a system log…'],
    text: 'Follow the Windows Event Log, the macOS unified log, or the systemd journal beside your app’s logs, each record with its own time, level, and fields such as provider, subsystem, or unit.',
    example: 'kind:system level:>=error',
    target: 'railAddSystem',
    command: 'logline.followSystemLog',
    docs: 'system-logs',
  },
  {
    section: 'capture',
    title: 'Your app in the browser',
    where: ['Sources rail', '+', 'Open a browser…'],
    text: 'Open your app in a browser Logline watches. Its console, uncaught errors, and network requests appear beside the server logs, so one search finds a failed request and the error behind it. Open a request and choose Record headers and bodies to keep them, redacted, for its origin.',
    example: 'kind:request status:5xx',
    target: 'openBrowser',
    command: 'logline.openBrowser',
  },
  {
    section: 'capture',
    title: 'Receive OpenTelemetry',
    where: ['Sources rail', '+', 'Receive OpenTelemetry'],
    text: 'Start a receiver on this machine. Instrumented apps you start from Logline, a debug session, or a new terminal send their logs, traces, and metrics to it, over HTTP on port 4318 or gRPC on 4317. Once it runs, the Status panel under the status bar’s check mark stops it.',
    example: 'http://127.0.0.1:4318',
    target: 'railAddOtlp',
    fallback: 'statusIcon',
    docs: 'opentelemetry-and-traces',
  },
  {
    section: 'connections',
    title: 'Add a connection',
    where: ['Connections tab', 'Add connection'],
    text: 'Choose a store, or paste its address, fill in how to reach it, and press Connect. For a database, pick the log table with a preview of its rows, or none to only run queries. Passwords and keys stay in VS Code secret storage, never in settings; Aurora and RDS can sign in with AWS IAM instead.',
    target: 'connectionTab',
    fallback: 'sourceRail',
    docs: 'connections',
  },
  {
    section: 'connections',
    title: 'Edit a connection',
    where: ['Connections tab', 'A connection', 'Edit'],
    text: 'Opens the same form filled in and connects, to rename the connection, sign in again, or choose another table and columns. A saved password is kept while the connection points at the same server; its runs stay with it.',
    command: 'logline.editConnection',
    target: 'sourceRail',
    docs: 'connections',
  },
  {
    section: 'connections',
    title: 'Search production',
    where: ['Select a connection', 'Run'],
    text: 'Your search becomes the store’s own query, shown before it runs. Each Run is a run of its own, so earlier results stay to compare.',
    example: 'service:checkout level:error',
    target: 'connectionRun',
    fallback: 'sourceRail',
  },
  {
    section: 'connections',
    title: 'Tail as it happens',
    where: ['Connection controls', 'Tail'],
    text: 'New rows and logs appear as they arrive. Stop the tail from the connection’s row in the rail.',
    target: 'connectionTail',
    fallback: 'sourceRail',
  },
  {
    section: 'connections',
    title: 'Choose a Datadog service',
    where: ['Connection controls', 'Service'],
    text: 'Suggests the services that logged in the range, by how many logs; type to find one. Choosing one sets the service: term of the filter, so Run and Tail follow that service.',
    target: 'connectionService',
    fallback: 'sourceRail',
  },
  {
    section: 'connections',
    title: 'Type Datadog syntax',
    where: ['Connection controls', 'Datadog syntax'],
    text: 'Type a query in Datadog’s own syntax, which Run and Tail send as typed; the search box then only narrows what is shown.',
    example: 'service:(checkout OR payments) @http.status_code:>=500',
    target: 'connectionSyntax',
    fallback: 'sourceRail',
  },
  {
    section: 'connections',
    title: 'Search CloudWatch log groups',
    where: ['Connection controls', 'Filter pattern'],
    text: 'A CloudWatch connection reads up to 10 log groups with an AWS profile, as the AWS CLI does. Fields such as level:error become a filter pattern on JSON logs, and service: chooses the log groups read; press Filter pattern to type one yourself.',
    example: '{ $.level = "error" && $.durationMs > 500 }',
    target: 'connectionSyntax',
    fallback: 'sourceRail',
    docs: 'cloudwatch-logs',
  },
  {
    section: 'connections',
    title: 'Search Grafana Loki',
    where: ['Connection controls', 'LogQL'],
    text: 'A Loki connection reads self-hosted Loki or Grafana Cloud. Words match lines without case, fields are read from JSON lines and stream labels, and service: chooses the streams; press LogQL to type a query yourself.',
    example: '|= "checkout" | json | status >= 500',
    target: 'connectionSyntax',
    fallback: 'sourceRail',
    docs: 'grafana-loki',
  },
  {
    section: 'connections',
    title: 'Search Splunk',
    where: ['Connection controls', 'SPL'],
    text: 'A Splunk connection reads Splunk Enterprise or Splunk Cloud with a token or a user and password. Words match any part of a log, and fields are the ones Splunk extracts; press SPL to type a search yourself.',
    example: 'index=web status>=500 NOT healthcheck',
    target: 'connectionSyntax',
    fallback: 'sourceRail',
    docs: 'splunk',
  },
  {
    section: 'connections',
    title: 'Search Elasticsearch',
    where: ['Connection controls', 'Lucene'],
    text: 'An Elasticsearch or OpenSearch connection searches the index pattern you chose by the types of its fields: keywords match any part of a value, text its words. Press Lucene to type a query as in Kibana.',
    example: 'service.name:checkout AND log.level:error',
    target: 'connectionSyntax',
    fallback: 'sourceRail',
    docs: 'elasticsearch-and-opensearch',
  },
  {
    section: 'connections',
    title: 'Search Google Cloud Logging',
    where: ['Connection controls', 'Logging query'],
    text: 'A Cloud Logging connection reads a Google Cloud project with your gcloud sign-in. level: is the severity, and other fields are read from each entry and its JSON payload; press Logging query to type one yourself.',
    example: 'severity>=ERROR AND resource.type="cloud_run_revision"',
    target: 'connectionSyntax',
    fallback: 'sourceRail',
    docs: 'google-cloud-logging',
  },
  {
    section: 'connections',
    title: 'Search Azure Monitor',
    where: ['Connection controls', 'KQL'],
    text: 'An Azure Monitor connection reads a Log Analytics workspace, with its Application Insights and container logs, with the Microsoft account VS Code is signed in to. Press KQL to type a query: one that starts with | reads the connection’s tables.',
    example: '| where level == "error" and message contains "timeout"',
    target: 'connectionSyntax',
    fallback: 'sourceRail',
    docs: 'azure-monitor',
  },
  {
    section: 'connections',
    title: 'Search failed CI jobs',
    where: ['Add Connection', 'GitHub Actions, GitLab CI, or Azure Pipelines'],
    text: 'A GitHub Actions, GitLab CI, or Azure Pipelines connection reads the logs of the jobs that failed in the newest failed runs, with your VS Code GitHub or Microsoft sign-in or a GitLab access token. Each failed test is an event of its own, and is marked on its line in the editor.',
    example: 'kind:test-failure',
    command: 'logline.addConnection',
    docs: 'github-actions',
  },
  {
    section: 'connections',
    title: 'Run SQL',
    where: ['Connection controls', 'Run SQL…'],
    text: 'Run a read-only SELECT on a database. Columns named like a time, level, or message are read as those.',
    example: "SELECT * FROM app_logs WHERE severity = 'error'",
    target: 'connectionSql',
    fallback: 'sourceRail',
  },
  {
    section: 'connections',
    title: 'Open a Datadog link',
    where: ['Connection controls', 'Open link…'],
    text: 'Paste a Log Explorer link to fetch its search and, for a log with a trace, every log of that trace.',
    target: 'connectionLink',
    fallback: 'sourceRail',
  },
  {
    section: 'connections',
    title: 'Chart a metric',
    where: ['Metrics tab', 'Metric query'],
    text: 'Chart a Datadog metric or a SELECT of time and value, then drag across a spike to fetch the logs from that window.',
    example: 'avg:trace.http.request.duration{*}',
    target: 'metricInput',
    fallback: 'metrics',
    docs: 'metrics-from-connections',
  },
  {
    section: 'search',
    title: 'Build a query',
    where: ['Search box'],
    text: 'Combine free text, phrases, negation, OR, field filters, numeric ranges, level comparisons such as level:>=error, regular expressions, and time windows. Applied terms become chips you can edit.',
    example: 'status:5xx last:15m',
    target: 'search',
  },
  {
    section: 'search',
    title: 'Search syntax',
    where: ['Search box', 'Syntax'],
    text: 'Every operator, with an example of each.',
    example: 'message:/time.?out/i',
    target: 'searchHelp',
  },
  {
    section: 'search',
    title: 'Summarize what matches',
    where: ['Search box', '|'],
    text: 'End a search in a summary to see a table in place of the rows: count, or sum, avg, min, max, p50, p95, or p99 of a numeric field, by up to three fields. Choose a group to see its logs.',
    example: 'level:error | count by route',
    target: 'search',
    docs: 'summaries-in-a-search',
  },
  {
    section: 'search',
    title: 'Filter by level',
    where: ['Top row', 'All levels'],
    text: 'Choose any combination of Trace, Debug, Info, Warn, Error, Fatal, and Unclassified.',
    target: 'levelButton',
  },
  {
    section: 'search',
    title: 'Filter from a value',
    where: ['Table', 'right-click a value'],
    text: 'Include or exclude a value without retyping it. Your other filters stay.',
    example: 'service:"checkout"',
    target: 'eventsTable',
  },
  {
    section: 'search',
    title: 'Reuse a search',
    where: ['Search box', 'Saved searches'],
    text: 'Save the current query, source, and levels, and apply them again later.',
    target: 'searchTools',
  },
  {
    section: 'search',
    title: 'Watch a saved search',
    where: ['Search box', 'Saved searches', 'eye icon'],
    text: 'Count the new logs that match a saved search. The count shows beside the status bar item, and choosing the search shows them and starts the count again.',
    example: 'level:error service:checkout',
    target: 'searchTools',
    docs: 'search-and-filters',
  },
  {
    section: 'search',
    title: 'Alerts',
    where: ['Command Palette', 'Logline: Add Alert…'],
    text: 'Be told when too many requests fail, their p95 goes over a limit, or a running source goes quiet. An alert that fires shows on the status bar item and in Needs attention, which opens its logs, and goes away when things recover.',
    docs: 'alerts',
  },
  {
    section: 'search',
    title: 'Highlight rows',
    where: ['Top row', 'View', 'Highlights'],
    text: 'Color the rows that match a search, with a bar at their left edge, without hiding any. Add the applied search, type one, or right-click a cell and choose Highlight value; a row takes the color of the first rule it matches. Color by this value follows one value, such as a requestId, through the logs, and Add marker draws a divider at the current time.',
    example: 'level:warn',
    target: 'viewButton',
    docs: 'highlights-and-pinned-rows',
  },
  {
    section: 'search',
    title: 'Logs from your changes',
    where: ['Top row', 'Search'],
    text: 'In a git repository, type changed:true, offered in the search suggestions, to keep only logs from code you changed since the last commit.',
    example: 'level:error changed:true',
    target: 'search',
  },
  {
    section: 'inspect',
    title: 'Live and Browse',
    where: ['Top row', 'Live'],
    text: 'Live keeps the newest rows on top. Scroll down to read and rows hold still; scroll back to the top to follow again.',
    target: 'follow',
  },
  {
    section: 'inspect',
    title: 'Open an event',
    where: ['Table', 'click an event'],
    text: 'An inspector beside the list shows its message, fields, exceptions, and raw event, and opens the line that logged it and the logs around it from the same run. The list keeps updating. Up and Down on a message move between events, and Escape closes it. Drag its left edge to resize it.',
    target: 'eventsTable',
  },
  {
    section: 'inspect',
    title: 'Analyze the filter',
    where: ['Analyze tab'],
    text: 'Error rate and latency at a glance, volume over time, requests by route, status codes, top values, patterns, and error groups. Click any of them to filter to it. Drag across the volume chart to zoom into a window or compare it with the rest.',
    target: 'analyze',
    docs: 'analysis',
  },
  {
    section: 'inspect',
    title: 'Chart a search over time',
    where: ['Analyze', 'Volume', '+ Series'],
    text: 'Chart how often a search matches, or the average, p95, or largest value of a numeric field, on the same time axis as the volume chart. Chart over time beside a pattern, a value, the search box, or a field in the inspector does it in one click.',
    example: 'p95 durationMs · service:checkout',
    target: 'analyze',
    docs: 'analysis',
  },
  {
    section: 'inspect',
    title: 'What sets errors apart',
    where: ['Analyze', 'What sets errors apart'],
    text: 'The field values far more common among errors than in the other logs, with both shares side by side. Click one to see its logs.',
    target: 'analyze',
    docs: 'analysis',
  },
  {
    section: 'inspect',
    title: 'Choose columns',
    where: ['Top row', 'View', 'Columns'],
    text: 'Show detected or custom fields. Drag headers to reorder and dividers to resize; click a header to sort.',
    example: 'method · path · status',
    target: 'viewButton',
  },
  {
    section: 'inspect',
    title: 'Read plain-text formats',
    where: ['Inspector', 'Parse lines like this…'],
    text: 'Access logs, Django, Rails, Spring Boot, Serilog, syslog, and other common formats get their time, level, and fields. For a format of your own, open one of its events and choose Parse lines like this…: it suggests a pattern, marks each group on the line, and previews the rule on recent lines before saving it.',
    example: 'status:5xx durationMs:>500',
    setting: 'logline.parsers',
    docs: 'parsing-rules',
  },
  {
    section: 'inspect',
    title: 'Fold repeated lines',
    where: ['Top row', 'View', 'Rows'],
    text: 'Consecutive rows with the same message, level, source, and run show as one, with a count such as ×37; open it to see when the first and last were logged, or Show all. Show time since previous row adds how long after the row before each was logged.',
    target: 'viewButton',
  },
  {
    section: 'inspect',
    title: 'Pin an event',
    where: ['Inspector', 'Pin'],
    text: 'Keep an event in a Pinned strip above the table, whatever the filter or page, one click from the inspector. Press p on a row to pin or unpin it.',
    target: 'eventsTable',
    docs: 'highlights-and-pinned-rows',
  },
  {
    section: 'inspect',
    title: 'Jump between logs and code',
    where: ['Editor', 'CodeLens above a log call'],
    text: 'Log statements show how often they fired above them, and what they logged last at the end of their line. Click the CodeLens to filter Logs; hover the value to copy it or break there.',
    example: 'logline.logLenses',
    setting: 'logline.logLenses',
  },
  {
    section: 'inspect',
    title: 'Errors on the line that threw them',
    where: ['Editor', 'After the line', 'Problems'],
    text: 'The line of your code that raised a captured error is marked with the error, how often it happened, and how long ago, and so is a test that failed locally or in CI. Frames in compiled JavaScript are mapped through source maps to the source you edit. Its quick fixes show the error’s events, run the test again, add a breakpoint, or hand it to an agent.',
    setting: 'logline.runtimeErrors',
    docs: 'runtime-errors-in-the-editor',
  },
  {
    section: 'inspect',
    title: 'Insert a log line',
    where: ['Editor', 'Ctrl+Alt+L (Cmd+Alt+L on macOS)'],
    text: 'Adds a log line for the expression at the cursor, using the logger the file already uses, and its CodeLens shows the latest value it logged. Remove Inserted Logs in Workspace deletes them all.',
    command: 'logline.insertLog',
    docs: 'insert-logs',
  },
  {
    section: 'inspect',
    title: 'Break when it logs',
    where: ['More actions', 'Break on matching logs'],
    text: 'Pause a debug session right after it logs anything that matches your filter.',
    target: 'breakOnLogs',
  },
  {
    section: 'inspect',
    title: 'Fix risky log statements',
    where: ['Status bar', 'N issues'],
    text: 'Log doctor flags statements that logged secrets or personal data, dropped an exception, or flood the logs, with quick fixes. While it has findings, the chip opens them.',
    target: 'issuesChip',
    fallback: 'statusIcon',
    command: 'logline.showLogHealth',
  },
  {
    section: 'traces',
    title: 'Follow a request',
    where: ['Requests tab'],
    text: 'Each operation your app served, such as GET /orders/*, with its count, errors, p50 and p95, from plain logs that name a method and path or share a request id. Choose one for its recent requests. A request opens beside the list: with spans, as a waterfall across services; without them, as a timeline of its logs. Click a span for its attributes, events, and logs.',
    target: 'traces',
    docs: 'opentelemetry-and-traces',
  },
  {
    section: 'traces',
    title: 'See how services call each other',
    where: ['Requests tab', 'Service map'],
    text: 'Services, databases, queues, and outside hosts from OpenTelemetry spans, with the calls, errors, and latency between them. Search to map only the matching requests, and choose a service or a line to list the requests behind it.',
    target: 'traces',
    docs: 'opentelemetry-and-traces',
  },
  {
    section: 'traces',
    title: 'Find what made a request slow',
    where: ['Requests tab', 'A trace', 'Flame graph or Compare'],
    text: 'Flame graph shows where the time went, with calls that ran at once on rows of their own. Compare sets the trace beside another, such as the median of its operation, and lists the biggest causes of the difference first.',
    target: 'traces',
    docs: 'opentelemetry-and-traces',
  },
  {
    section: 'traces',
    title: 'Read AI calls',
    where: ['AI tab', 'LLM calls'],
    text: 'Every LLM call your app makes, tool execution, and agent run with its model, tokens, cost, and latency. The rail picks a model, a kind, or errors only, and each call’s conversation opens in the inspector.',
    example: 'gen_ai.*',
    target: 'aiCalls',
    fallback: 'traces',
  },
  {
    section: 'traces',
    title: 'See Codex and Claude Code usage',
    where: ['VS Code status bar', 'Logline icon'],
    text: 'The item with the Logline icon on the right of the VS Code status bar shows today’s tokens across your agents and what they cost in dollars at API prices, and opens the Agents view. Turn on Codex usage and it adds how much of Codex’s plan limit is used, with each limit and when it resets on hover; Show Claude Code Usage adds Claude Code’s. The hover also adds up the last 7 days and this month. Session files are read on this machine only.',
    command: 'logline.enableCodexUsage',
    docs: 'ai-usage-in-the-status-bar',
  },
  {
    section: 'traces',
    title: 'Watch metrics',
    where: ['Metrics tab'],
    text: 'OpenTelemetry metrics with each series’ latest value and trend, next to metric queries you watch on a connection.',
    target: 'metrics',
    fallback: 'statusIcon',
  },
  {
    section: 'compare',
    title: 'Compare with local',
    where: ['Connection controls', 'Compare with local'],
    text: 'Line up a production run’s errors with your newest local runs, matched by message across machines.',
    target: 'compare',
    fallback: 'sourceRail',
    docs: 'compare-production-with-local-runs',
  },
  {
    section: 'compare',
    title: 'What each status means',
    where: ['Compare tab'],
    text: 'Reproduced: in production and your newest run. Fixed locally: gone from your newest run. Not seen locally: production only. New: only in your newest run.',
  },
  {
    section: 'share',
    title: 'Ask agent',
    where: ['Top row', 'Ask agent'],
    text: 'Fix errors in view, Verify my last change, or Why is this slow? hands the task to an agent, sharing first; Reproduce production error joins them once agents may fetch from a connection. Start sharing shares what is captured in this window until you stop. Common credentials are redacted, and agents cannot run or stop anything.',
    target: 'shareAgent',
    docs: 'claude-code-codex-and-other-mcp-clients',
  },
  {
    section: 'share',
    title: 'Choose what agents read',
    where: ['Ask agent', 'Sharing'],
    text: 'Share everything, or only the runs you pick. Share with agent in an open event also shares its exact run. While sharing, the button says which agent reads, or the step to take first when none does.',
    target: 'shareMenuButton',
  },
  {
    section: 'share',
    title: 'Set up for my agent',
    where: ['Command Palette', 'Logline: Set Up for My Agent'],
    text: 'One step turns on terminal capture, shares what Logline captures in every window, and connects the agent found in your editor. It shows what it will do first, and Stop sharing ends it.',
    command: 'logline.setUpForAgent',
    docs: 'set-up-for-your-agent-in-one-step',
  },
  {
    section: 'share',
    title: 'Fix an error',
    where: ['Logs', 'error row', 'Fix'],
    text: 'Hands one error to Copilot, or to a new Claude Code or Codex session, with the event to start from, shared first if it is not yet. Logline then follows the fix in a banner above the logs, in the AI tab’s Fixes, and in Needs attention in the side bar: the files the agent changes, the run it starts again to check, and Fixed or Not fixed, with Send back. Shift or Cmd/Ctrl click picks several rows to send together.',
    command: 'logline.investigate',
    docs: 'fix-an-error-with-an-agent',
  },
  {
    section: 'share',
    title: 'Follow fixes and agents in the AI tab',
    where: ['AI tab'],
    text: 'Fixes lists each error handed to an agent and where it stands, with Show error, Send back, Review, and Dismiss. Sharing says what agents read and when each last read it. Agent sessions lists Claude Code, Codex, and Copilot sessions with their tokens and failed calls; LLM calls lists your app’s own.',
    target: 'aiCalls',
    docs: 'the-ai-tab',
  },
  {
    section: 'share',
    title: 'See what your agents did',
    where: ['Sources rail', 'Add logs', 'Show agent sessions…'],
    text: 'Each prompt, tool call, and reply of Claude Code, Codex, and Copilot in this folder shows beside your app’s logs, a failed tool call as an error. Transcripts are read on this machine only.',
    example: 'kind:agent level:error',
    command: 'logline.showAgentSessions',
    setting: 'logline.agentSessions.enabled',
    docs: 'agent-sessions',
  },
  {
    section: 'share',
    title: 'Connect Claude Code or Codex',
    where: ['AI tab', 'Sharing', 'Connect'],
    text: 'Register Logline with an agent once. It also gets skills such as one that checks a change in the logs it produces. Ask agent → Agents and connections… opens it.',
    example: '/logline-verify',
    target: 'aiCalls',
  },
  {
    section: 'share',
    title: 'Let agents fetch production logs',
    where: ['AI tab', 'Sharing', 'Connections agents may fetch from'],
    text: 'Allow a connection, and agents you share with can fetch its logs and check that a fix removed an error.',
    target: 'aiCalls',
  },
  {
    section: 'share',
    title: 'Export or copy',
    where: ['More actions', 'Export logs…'],
    text: 'Save JSON Lines, JSON, CSV, or AI context Markdown with the current source, run, and filters, redacted by default. Session for a teammate saves one file that opens in their Logline with the same rows, runs, and traces.',
    example: 'Session for a teammate',
    target: 'export',
  },
  {
    section: 'share',
    title: 'Import offline logs',
    where: ['Sources rail', '+', 'Import logs…'],
    text: 'Load JSON, JSONL, CSV, plain text, or a HAR file saved from a browser’s network panel into a source of its own for searching and analysis. Each request in a HAR becomes a row like browser capture’s.',
    docs: 'import-and-export',
    target: 'import',
  },
  {
    section: 'settings',
    title: 'Where the Logs open',
    where: ['Command Palette', 'Logline: Open Logs in Side Bar'],
    text: 'Keep the Logs in the panel, in the secondary side bar beside your code (VS Code 1.104 or later), or in an editor tab with Open Logs in New Tab. Show Logs opens them where you chose.',
    command: 'logline.openLogsInSideBar',
    setting: 'logline.preferredLocation',
    docs: 'where-the-logs-open',
  },
  {
    section: 'settings',
    title: 'Updates',
    where: ['Logs panel', 'Update'],
    text: 'When a newer Logline is out, an Update button appears at the top of the Logs panel, even if your editor updates extensions by itself. It installs the update, then becomes Reload. Turning off extensions.autoCheckUpdates turns it off.',
    docs: 'updates',
  },
  {
    section: 'settings',
    title: 'Time zone',
    where: ['Settings', 'logline.timezone'],
    text: 'Show times in your computer’s zone, in UTC, or in any IANA time zone, such as America/New_York, to read a server’s logs in its own time.',
    setting: 'logline.timezone',
  },
  {
    section: 'settings',
    title: 'Memory',
    where: ['Status bar', '✓', 'Memory'],
    text: 'Logs stay within a memory budget, oldest first out. The Status panel shows how much is used and what was received, kept, and discarded, with a link to the limits. A meter also shows in the status bar once the logs use 80% of the budget.',
    example: '50,000 events · 100 MiB',
    target: 'statusIcon',
  },
  {
    section: 'settings',
    title: 'Send feedback',
    where: ['More actions', 'Send feedback…'],
    text: 'Tell the Logline developers what to build, or vote on what comes next, in a short form in the panel. You see exactly what will be sent, with credentials and personal details such as email addresses replaced; with usage counts off, it offers a GitHub issue instead.',
    target: 'suggestFeature',
    command: 'logline.suggestFeature',
  },
  {
    section: 'settings',
    title: 'Usage data',
    where: ['Settings', 'Agents and privacy'],
    text: 'Logline sends anonymous usage counts, such as which features are used, never log content, searches, paths, or names. It follows VS Code’s telemetry setting; turn it off for Logline here. Logline: Show Usage Data lists what was sent.',
    setting: 'logline.telemetry.enabled',
    docs: 'usage-data',
  },
  {
    section: 'settings',
    title: 'Redact what you export',
    where: ['Settings', 'Agents and privacy'],
    text: 'Common credentials and secret-like fields are redacted by default. Add your own field names and replacement text.',
    example: '[REDACTED]',
    setting: 'logline.redactExports',
  },
  {
    section: 'settings',
    title: 'Keep logs on disk',
    where: ['Settings', 'Memory and disk'],
    text: 'Also write captured logs to .logline/latest.log, rolled over at a size you choose.',
    example: '.logline/latest.log',
    setting: 'logline.persistLogs',
  },
  {
    section: 'settings',
    title: 'Status and troubleshooting',
    where: ['Status bar', '✓'],
    text: 'A panel with capture, the OpenTelemetry receiver, agents, log issues, and memory, each with its switch. Its Troubleshooting link shows what Logline is doing in this window, with a fix for anything off or broken.',
    target: 'statusIcon',
  },
];

/** Keyboard shortcuts in the Logs panel, for the guide's Keyboard section. */
export const GUIDE_KEYS: [keys: string, action: string][] = [
  ['← →', 'Move between tabs'],
  ['↑ ↓  Home  End', 'Move between sources and runs in the rail, or items in a menu'],
  ['Delete', 'Remove the focused source in the rail'],
  ['Enter', 'Apply the filter you typed'],
  ['Escape', 'Close a menu, panel, the inspector, or surrounding logs'],
  ['Arrow keys in the table', 'Move between cells; Shift+F10 opens a cell’s actions'],
  ['↑ ↓ on a message', 'Open the previous or next event while one is open'],
];

/** How far someone has got, for the guide's Get started steps. */
export interface GuideProgress {
  captured: boolean;
  searched: boolean;
  shared: boolean;
}

export const latestGuideRelease = GUIDE_RELEASES[0];
export const GUIDE_STATE_KEY = 'logline.guide.lastSeenVersion';

export function guideStatus(lastSeenVersion: string | undefined): GuideStatus {
  return { version: latestGuideRelease.version, unread: lastSeenVersion !== latestGuideRelease.version };
}

/** The guide's new sections someone has opened, for the release that marked them new. */
export const GUIDE_SEEN_KEY = 'logline.guide.seenSections';
export interface GuideSeen {
  version: string;
  sections: string[];
}

/** The sections still to show as New: new in this release, and not opened since it came out. */
export function unseenNewSections(seen: Partial<GuideSeen> | undefined): string[] {
  const opened = seen?.version === latestGuideRelease.version && Array.isArray(seen.sections) ? seen.sections : [];
  return GUIDE_SECTIONS.filter((section) => section.isNew && !opened.includes(section.id)).map((section) => section.id);
}

/** What to store once a section is opened; a section not new in this release changes nothing. */
export function markSectionSeen(seen: Partial<GuideSeen> | undefined, id: string): GuideSeen | undefined {
  if (!GUIDE_SECTIONS.some((section) => section.isNew && section.id === id)) return undefined;
  const current = seen?.version === latestGuideRelease.version && Array.isArray(seen.sections) ? seen.sections : [];
  if (current.includes(id)) return undefined;
  return { version: latestGuideRelease.version, sections: [...current, id] };
}
