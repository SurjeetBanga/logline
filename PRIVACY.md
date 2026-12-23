# Privacy and usage data

Logline keeps the logs it captures on your machine. Apart from what you share with an agent or fetch from a connection you added, and an [update check](#update-checks), the only thing it sends is **anonymous usage counts**, so the people who build it can see which features are used, where they are slow, and where they fail.

## What is sent

Usage counts are events such as "a terminal capture started", "the Requests view was opened", or "an agent called `logline_search_logs` and it took 25 to 49 ms". Each property is a fixed choice, true or false, or a bucket such as `10-99`, never an exact number. [telemetry.json](telemetry.json) lists every event and property, and **Logline: Show Usage Data** shows every event sent from your window.

Every event carries:

- An anonymous ID: a random value Logline makes for each VS Code profile, and for each remote host it runs on, such as an SSH server or a container. It is not your VS Code machine ID, is not shared with other extensions, and is never tied to your name, account, or email.
- When it happened, to the minute.
- The Logline and VS Code versions; the editor (VS Code, Cursor, Windsurf, VSCodium, or other); desktop or web; local, SSH, WSL, container, or Codespaces.
- The operating system and processor type, the number of CPU cores in a range (such as 5-8), and the memory in a range (such as 16-31 GB).

Events cover:

- **Use**: the day you first use Logline each day, the commands you run, the kinds of capture you start (such as a terminal, a Docker container, Kubernetes pods, or output piped into the `logline` command, never their names), when the Logs panel opens, the views you open and how you opened each (its tab, reopened where you left the panel, charting a search from the search box or an open event, the guide's **Show me**, or another way), which panel actions you use by name (such as opening an event, exporting, saving a session for a teammate, saving a search, saving a parsing rule, adding a highlight rule or coloring rows by a value, pinning a row, adding a marker or showing the logs after one, showing or copying the summary a search ends in, choosing a section of the AI tab, choosing the service map, a trace's flame graph, or its comparison with another trace, showing, reviewing, or dismissing a fix handed to an agent, opening the side bar from the tour's last card, or zooming, adding a series, or opening the logs behind a row in Analyze, never what they acted on), which actions you use in the side bar's **Run**, **Needs attention**, and **Agents** views, by name (such as showing an error, a session, or a request, showing, changing, or removing an alert, restarting a run, opening its address, or changing the **Agents** view's chips or sort), and whether you chose the AI usage item in the status bar, never what they acted on, how wide the panel is in a range, which way in you took from the welcome, whether you took the tour it offers once your first logs arrive, whether you finished or skipped the panel tour, whether you opened Logline from the status bar, a file's menu, a terminal's menu, the empty panel, the Sources rail's offer of agent sessions, or the **Add logs** menu, when you start a run from the **Run** view and what it came from (a package.json script, a launch configuration, a task, a compose service, a saved server, or a command run before), whether it was run before, and whether nothing had been captured yet, never its name or command, and the first time you reach a few steps such as your first search or first share.
- **Searches**: which operators a search used (fields, `-`, regex, time ranges, comparisons, `*`, `changed:`, `OR`, a summary such as `| count`), which of Logline's own fields it filtered on, such as `level` or `service`, and how many events it found, in ranges. Never what you searched for, and never your own field names.
- **Connections**: the type (Datadog, Postgres, and so on), how it signs in, and whether a search, tail, query, or test worked, with its time and row count in ranges.
- **Log doctor**: which kinds of problem it found, such as a secret or a noisy statement, once a session; the actions you take on them; and a thumbs up or down you give a kind of finding. Never the statement, file, or value.
- **Agents**: when you share logs, how (all, chosen runs, one event, or from the window's start after the one-step setup), how much in ranges, and which agents were set up to read it then (Copilot, Claude Code, Codex, or the editor's own); how connecting an agent went, and what Logline found right after: whether the command that registers it succeeded, or whether the editor's own agent started Logline's server; whether the one-step setup was offered, accepted, finished, or stopped at sharing or connecting, and for which kind of agent; whether you stopped sharing or the window closed; whether an agent that started Logline's server found the window, or why not (it runs in a folder no window has open, or its editor did not say the folder), whether it then asked for Logline's tools, and whether any logs were shared at each of those times; which kind of agent called (Claude Code, Codex, Cursor, Copilot, or other); which tool it called, whether it worked, how long it took, and how many values were redacted from its result, in a range; and, for **Investigate**, which kind of agent an error was handed to (Copilot, Claude Code, Codex, or a copied prompt), where it was started (Analyze, an open event, the editor, the Command Palette, Investigate Again, the side bar, an error row's **Fix**, rows picked in the Logs panel, or an **Ask agent** workflow, and which workflow), whether it was a test that failed in CI, how long until an agent read the shared logs, and whether the error then stopped or happened again. Never the error or the prompt.
- **Settings**: which Logline setting changed, and its new value only when it is on or off, a number in a range, or one of the setting's own choices.
- **Was it helpful**: a few minutes after **Ask Copilot** opens an investigation, Logline may ask whether it helped, at most once a week and three times in all, and sends Yes or No. Never the chat.
- **Performance and errors**: how long activation, the first logs in the panel, searches, imports, and the panel's larger views (Analyze, traces, AI calls, an event's details, surrounding logs) took, with how many events were held, in ranges, and for an import the kinds of file it read (JSON Lines, JSON, CSV, HAR, text, or a Logline session); and failures by area and a code Logline names, such as a command that failed by its command id, a failure to start, or a failure in the panel's own script, never their message. A failure in the panel's own script also says its built-in type (such as `TypeError`), whether it was a rejected promise, the line and column in Logline's own bundled script where it was thrown, so it can be found in Logline's code, and which tab the panel showed; never its message or stack.
- **Captures**: whether a capture started by itself, whether terminal capture is on only by default, and whether a terminal has the shell integration capture needs, and whether it came up late, with its kind of shell (POSIX, PowerShell, or cmd), for PowerShell whether it is Windows PowerShell or PowerShell 7, whether shell integration is turned off in VS Code's settings, and for a terminal without it, which cause Logline found: the setting, a terminal started with arguments of its own, an execution policy, one set by Group Policy, Constrained Language mode, an old PowerShell, a shell without shell integration, or none it could tell. A daily count of terminal commands captured, run while capture was off, or with no output to read, of terminals without shell integration, and of those, how many brought it up late. Never a command.
- **Debugging and tests**: the kind of debugger a debug session used, such as Node.js, Python, or .NET, once a session; when an exception snapshot is recorded, how many frames and variables it held, in ranges; and when a local test run fails or fixes tests, its test runner, such as Vitest or pytest, and how many, in ranges. Never a value, variable name, test name, file, or command.
- **In the editor**: when **Insert Log** adds a line, the language and whether it used the file's own logger. Never the expression or the file.
- **Prompts**: how you answered the rating, feedback, and update questions, the offer to capture a terminal, the notice that a terminal is being captured, the notice that a terminal cannot be captured, the question whether to open new terminals with the **PowerShell (Logline)** profile, and the offer to open a browser. Never the command or the address that led to an offer.
- **Uninstall**: when Logline is removed and the editor restarts, one event with how long ago it was installed, in a range, and which firsts it reached, sent only if usage counts were on when Logline last ran. Logline keeps what that event needs, its anonymous id and those firsts, in a small file in its own extension folder while usage counts are on, and removes the file while they are off.
- **A daily summary**: active minutes, how long the extension ran, searches and how many found nothing, events opened, panel actions used, events captured, dropped, and cut short, the share of recent events that were JSON, had no level, or had several lines, how many plain-text lines each format Logline knows read, how many a parsing rule of yours read (never which rule, its name, or its pattern), and how many nothing read, compiled files whose source map placed a stack frame, whether OpenTelemetry data came over HTTP or gRPC, sources, memory used, connections by type, agent use, the runtime errors and failed tests marked in the editor, test runs and the tests they failed, exception snapshots, the agent sessions shown and from which agents, and the kinds of debugger used, all in ranges.

## AI usage in the status bar

When you turn on **Show Codex Usage**, Logline reads the session files Codex keeps under `~/.codex` to show its plan limits and the tokens you used today, over the last days, and this month in the status bar and the **Agents** view. **Show Claude Code Usage** reads the session files Claude Code keeps under `~/.claude`, and any other folder Claude Code keeps an account in, for the same. What each file spent on each day, by model, is saved in Logline's own storage on your machine, with the file's path and never what a session said. This is read on your machine only. Nothing read is sent, and no token or limit figure is added to usage data.

## Agent sessions

When you turn on `logline.agentSessions.enabled`, Logline reads the transcripts Claude Code, Codex, and GitHub Copilot keep on your machine (under `~/.claude`, `~/.codex`, `~/.copilot`, and VS Code's storage for Copilot Chat) for sessions that worked in an open folder, and shows them as logs. While it is off, Logline reads only the start of a session file, to find which folder it worked in and offer to show it. What is read stays on your machine like any other log: it is shared with an agent only when you share, redacted, and none of it is added to usage data.

## Exception snapshots

While `logline.exceptionSnapshots` is on (the default), when a debug session stops on an exception, Logline asks the debugger for the exception and the local variables of the innermost frames in your code, at most 4 KB, and records them as an event in that debug run. Values are redacted like everything Logline shares, by field name and by what they look like. The event stays on your machine like any other log, is shared with an agent only when you share, and is never added to usage data. Logline only reads while the program is already stopped; it never pauses or resumes it.

## GitHub Actions connections

A GitHub Actions connection signs in with the GitHub account VS Code is signed in to. Logline asks VS Code for the token when a search runs, sends it only to GitHub's API, and never stores it. The repository and branch you enter are saved in the workspace settings, and are not added to usage data.

## Azure Monitor connections

An Azure Monitor connection signs in with the Microsoft account VS Code is signed in to. Logline asks VS Code for the token when a search runs, sends it only to the Log Analytics API of the Azure cloud you chose, and never stores it. The workspace ID, directory ID, cloud, and tables you enter are saved in the workspace settings, and are not added to usage data.

## Splunk connections

A Splunk connection signs in with the token, or the user and password, you enter. Either is kept in VS Code secret storage, never in settings, and sent only to the Splunk you named. To offer the connection, Logline looks for a Splunk address in your project's Compose file, on your machine. The address and index names are saved in the workspace settings, and are not added to usage data.

## GitLab CI connections

A GitLab CI connection reads a public project without signing in, or uses the access token you enter. The token is kept in VS Code secret storage, never in settings, and sent only to the GitLab you named. The project, branch, and GitLab URL are saved in the workspace settings, and are not added to usage data.

## Azure Pipelines connections

An Azure Pipelines connection signs in with the Microsoft account VS Code is signed in to. Logline asks VS Code for the token when a search runs, sends it only to `dev.azure.com`, and never stores it. The organization, project, branch, and directory ID you enter are saved in the workspace settings, and are not added to usage data.

## What is never sent

Log content. Search text or queries, including SQL, Datadog, and other connection queries. File paths, workspace or folder names, and git details. Connection names, hosts, ports, databases, indexes, and user names. Tool inputs and results, and prompts. Your IP address is discarded, and no location is derived from it.

## Suggestions and votes

**Send feedback…**, in **More actions** in the Logs panel, opens a short form in the panel with **Suggest a feature** and **Vote on what's next** tabs, as do **Logline: Suggest a Feature** and **Logline: Vote on What's Next** in the Command Palette. Nothing is sent until you press **Send**, and a suggestion shows exactly what will be sent. Before it leaves, Logline replaces credentials, email addresses, phone and long numbers, IP addresses, host names, URLs, and file paths, as you see in the form. Still, leave out anything that identifies you or your company. A suggestion and a vote are the only text Logline sends, and each is sent under a one-time ID of its own, so it cannot be tied to your anonymous ID or your usage counts.

With usage counts off, or if sending fails, the form offers a GitHub issue instead. A GitHub issue is public and shows your GitHub account, so read it before you submit it.

## Update checks

Unless `extensions.autoCheckUpdates` is off, Logline asks the store your editor installs from (the Visual Studio Marketplace or Open VSX) for its newest version, at most once a day, or hourly while the store does not answer, so it can show an **Update** button in the Logs panel when an update is out. The request names only the extension, and carries no anonymous ID or usage data. The store sees the request as it does your editor's own update checks. With update checks off, Logline makes no such request.

## Where it goes

Events are sent in batches about once a minute over HTTPS to [PostHog](https://posthog.com) in the EU (`eu.i.posthog.com`), and kept for 12 months. If a batch cannot be sent it is tried once more, then dropped; nothing is stored on disk to send later. Administrators can block that host.

## Turning it off

Usage counts follow VS Code's `telemetry.telemetryLevel`: they need `all`, and error codes need `error` or `all`. To turn them off for Logline only, set `logline.telemetry.enabled` to `false` in your user settings; a workspace or folder's settings cannot turn them back on. `DO_NOT_TRACK=1` in the environment turns them off too. Turning them off drops anything not yet sent.

## Deleting your data

Run **Logline: Show Usage Data** to see your anonymous ID, and email it to logline.dev@icloud.com, privately rather than in a public issue, asking for its data to be deleted. Its events are deleted where PostHog allows, and otherwise excluded from every report and left to expire with the rest after 12 months. To remove a suggestion you sent, quote it in the email: suggestions do not carry your anonymous ID. **Logline: Reset Usage ID** starts a new ID, so later events cannot be tied to earlier ones.
