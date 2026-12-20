# Changelog

All notable changes to Logline are documented in this file.

## Unreleased

### Changes

- Logline now says why a terminal cannot be read, and leads with the fix for that cause. On Windows it asks PowerShell, without your profile, for its version, language mode, and execution policies, and looks at the arguments the terminal started it with. With shell integration turned off in settings, the empty Logs panel and the notice offer **Turn On Shell Integration**. For a terminal that starts PowerShell with arguments of its own, such as a Developer PowerShell profile, which VS Code does not add shell integration to, they offer **Open PowerShell (Logline)** and **Add to PowerShell Profile…**, which adds VS Code's documented line to the end of your profile once you confirm. For an execution policy, they offer **Open PowerShell (Logline)**. For a policy set by Group Policy, Constrained Language mode, or PowerShell older than 5.1, where no terminal can run VS Code's script, **Run a command…** leads. Anonymous usage counts say which cause was found, never a path or a command; [PRIVACY.md](PRIVACY.md) lists it. See [Capture and live tail](docs/usage.md#capture-and-live-tail).
- A terminal whose shell integration comes up late, such as one with a slow PowerShell profile, is no longer reported as unreadable until a command runs in it: Logline reads it from the moment shell integration starts.
- An agent session's hover now sets out its usage as a table, the same in the **Agents** view and in the **AI** tab's **Agent sessions**: the session's title, then its agent, model, tokens in and out, tokens read from the prompt cache, cost with its input, output, cache read, and cache write parts, tool calls with the failed ones, and when it was last active, then where the prices came from. The **Agents** view's hovers also show quickly, styled like the editor's, as the Logs panel's do. See [Agent sessions](docs/usage.md#agent-sessions).
- **Clear logs** no longer clears your agents' sessions. It used to remove every Claude Code, Codex, and Copilot event, take ended sessions out of the Sources rail, and set each session's tokens, cost, and tool calls back to zero in the **Agents** view, the **AI** tab's **Agent sessions**, and the status bar hover's Copilot row. Now a clear removes your app's logs and leaves the agents' sessions as they were: their events, their runs, and what they spent. To drop a session, remove its run or its agent's source, which also takes it out of the **Agents** view and the status bar's totals; a session whose transcript is deleted goes too. The LLM calls of the app you are debugging are its logs, and still clear with them. See [Agent sessions](docs/usage.md#agent-sessions).
- Stack traces from compiled JavaScript now point at the source you edit. A frame such as `at total (out/cart.js:41:13)` is mapped through the build's source map to `src/cart.ts:52`. Its link in the inspector opens there and says so, and the error's mark in the editor, **Break here next time**, **Fix with agent**, `changed:true`, error grouping, and the frames agents receive all use the source line. Maps are read from the `sourceMappingURL` comment, inline or beside the file, or from the `.map` file next to it, only inside your workspace folders. For [browser capture](docs/usage.md#browser), maps come from the local dev server that served the script, so Vite modules and webpack bundles map too. See [Source maps for stack traces](docs/usage.md#source-maps-for-stack-traces).

- Tokens now come with what they cost in US dollars. The status bar's AI usage item adds today's estimate after the tokens, such as `64.2M tok  ≈ $43`, and its hover gives each agent's and the app's cost with today's total; Copilot shows `plan`, as it bills by plan request. The **Agents** view shows each session's cost, its tooltip breaks it into input, output, cache reads, and cache writes, and the header sums the sessions shown. In the Logs panel's **AI** tab, **Agent sessions** has a **Cost** column, and **LLM calls** shows each call's cost, a **Cost** tile, each model's cost in the rail, `no price` for a model Logline has no price for with **Add a price**, and a `cost:>0.01` filter. Costs are estimates at the providers' published API prices, which ship with Logline, so plans such as Claude Max or ChatGPT Pro bill differently. Claude Code's are priced by the model of each reply, with five-minute and one-hour cache writes at their own prices. `logline.aiUsage.prices` sets your own price for a model, `logline.aiUsage.discount` takes a percentage off the published prices, for every provider or by provider, and `logline.aiUsage.showCost` turns costs off. See [the usage guide](docs/usage.md#cost-in-dollars).
- PowerShell terminals that Logline could not read can now be captured. When PowerShell's execution policy blocks scripts, VS Code's shell integration does not start, so its output never reached Logline, and the panel could only suggest **Run Command**. The new **PowerShell (Logline)** terminal profile, in the terminal's profile list and as **Logline: Open PowerShell (Logline)**, starts the same PowerShell with VS Code's shell integration loaded under an execution policy for that process only, so no setting or policy changes. The empty Logs panel and the notice about a terminal Logline cannot read offer it first, and once a terminal it opened can be read, Logline asks once whether to use it for new terminals. See [the usage guide](docs/usage.md#capture-and-live-tail).
- An agent you set up for Logline is now one click from your errors. Few agents that could read the logs were ever asked to. The notification about errors caught while the Logs panel is hidden offers **Ask Agent** when an agent is set up, which hands the errors to it to find their cause, sharing the logs first when nothing is shared. And the one-step setup for Copilot ends with **Ask Copilot**, which opens Copilot's chat in agent mode with the first prompt filled in, beside **Copy Prompt**.
- Repeated lines fold into one row. Consecutive rows with the same message, level, and source show as their newest, with a count such as `×37` before the message, and opening it says when the first and last were logged, with **Show all** to see each. The new **Rows** section of the **View** popover turns this off, and adds an optional **Since previous** column with how long after the row before each row was logged, such as `+1.204 s`, with gaps of a second or more in bold.
- Plain-text logs in common formats now have their time, level, and fields. Until now a plain-text line could only be searched as words. Apache and Nginx access logs, Python's http.server, Django, uvicorn, Express (morgan), Next.js, Rails and Ruby's Logger, Spring Boot, Logback and Log4j, Python logging, Serilog, ASP.NET Core, Go's standard logger, and syslog are now recognized: the time in the line becomes the event's time, its level the row's level (an access log's by its status, so a 5xx is an error), the message loses the time and level the row already shows, and values such as `method`, `path`, `status`, `durationMs`, `bytes`, `logger`, and `thread` become fields, so `status:5xx` or `durationMs:>500` work as they do for JSON. ASP.NET Core's message, printed on the line under its `info: Category[14]` header, stays with it. See [the usage guide](docs/usage.md#columns-and-log-formats).
- Your own plain-text formats can be read too. The new `logline.parsers` setting takes parsing rules: a regular expression whose named groups become the event's `time`, `level`, and `message`, and fields such as `durationMs`, for the sources you name, with an optional time format and the words your logs use for each level. Patterns run on RE2, so no pattern can stall capture, and a rule that cannot be used is reported with **Open Settings**. See [Parsing rules](docs/usage.md#parsing-rules).
- `logline.timezone` takes any IANA time zone, such as `America/New_York` or `Asia/Kolkata`, as well as `local` and `utc`, so logs from a server elsewhere can be read in its own time. A connection search names its time window in that zone.
- **Parse lines like this…** writes a parsing rule for you. Open a plain-text event and choose it in the inspector, or choose **Parse its lines…** on a log doctor finding about values formatted into messages. The form suggests a pattern from the line, marks each group on the sample in its own color, and previews the rule on the source's recent lines, with how many it matches, before **Save to workspace settings** adds it to `logline.parsers`. The inspector also says which format an event was read with, such as *Parsed as Access log*.
- The OpenTelemetry receiver now takes OTLP over gRPC as well as HTTP. Apps and SDKs whose exporter uses the `grpc` protocol, which several languages default to, send to `127.0.0.1:4317` without a collector in between; logs, traces, and metrics arrive as they do over HTTP, with or without gzip. The port is `logline.otlp.grpcPort`, and `0` receives OTLP/HTTP only. If another collector already uses the port, Logline leaves it alone and **Show Status** says so. See [the usage guide](docs/usage.md#opentelemetry-and-traces).

## 1.28.0 — 2026-12-18

### Changes

- The **Update** button at the top of the Logs panel now shows for everyone when a newer Logline is out, not only when automatic updates are off. An editor that updates by itself checks only every few hours and keeps running the old version until the window reloads, so the button gets a new version to you sooner: it installs the update, or finds it already installed, then becomes **Reload**. Turning off `extensions.autoCheckUpdates` still turns it off. See [PRIVACY.md](PRIVACY.md#update-checks).
- **About Logline** no longer has a **Sponsor Logline** button, and the Marketplace listing no longer links to GitHub Sponsors.

### Fixes

- The close button of **About Logline** is centered in its circle. It was a text `×`, which sat off center in some fonts.

## 1.27.1 — 2026-12-14

### Fixes

- Claude Code sessions and usage show when Claude Code keeps its files outside `~/.claude`. Logline read only `~/.claude`, so with `CLAUDE_CONFIG_DIR` set, for example one folder for each account, the **Agents** view, the Logs panel, and the status bar's AI usage showed no Claude Code at all. It now reads every folder it finds: `~/.claude`, any `~/.claude-<name>` beside it other than a backup copy, the folder `CLAUDE_CONFIG_DIR` names in VS Code's environment or in the Claude Code extension's `claudeCode.environmentVariables`, and any listed in the new `logline.claudeConfigDirs` setting.
- Claude Code sessions show on Windows, and for a workspace opened through a link. A session was matched to the workspace folder letter for letter, so a drive VS Code names `c:` and Claude Code `C:`, or a folder whose link Claude Code had resolved, hid every session. Case is now ignored on Windows and macOS, whose file systems ignore it, and links are followed. Claude Code tokens found in two folders, such as a copied one, count once.

## 1.27.0 — 2026-12-14

### Changes

- **Highlight instead of filtering**: a marker icon in the search box, shown while a search is applied, turns the search into a highlight rule and clears the filter, so the rows it matches stand out in their color among all the others rather than being the only ones shown. A dot in the first rule's color on the **View** icon says rows are highlighted.
- **One AI tab**: the **AI calls** tab is now **AI**, always in the tab strip after **Requests**. Its rail has **Fixes** (each error handed to an agent, where it stands, Fixing, Still failing, or Fixed locally, and when, with **Show error**, **Send back**, **Review**, and **Dismiss**), **Sharing** (a card with what agents can read, since when, how many runs and events from each source, which agents read it and when they last did, with **Change scope**, **Stop sharing**, and **Connect Claude Code** or **Codex**, and **Connections agents may fetch from**, where you allow agents to fetch from a connection; with nothing shared, **Start sharing** shares everything captured in this window), **Agent sessions** (Claude Code, Codex, and Copilot sessions in this workspace with their tokens, tool calls, and failed calls; choosing one shows its run in Logs), and **LLM calls** (the list that was the AI calls tab, with its own filters). Each section with nothing to list says, in a card, what will show there and how to start; **LLM calls** offers **Receive OpenTelemetry** while the receiver is stopped. It opens on a fix when there is one, else on what is shared, else on the LLM calls, and remembers the section you chose.
- **More actions → Show** opens **Metrics**, **Issues**, or **Compare** before they have data. With nothing to show, **Requests**, **Metrics**, **Issues**, and **Compare** say so in the same card as the AI tab's sections: what will show there, and a button to start, such as **Receive OpenTelemetry**, **Open setting** while *Log doctor is off*, or **Import logs…** and **Add a connection** when there is nothing to compare with. The Requests tab's **Start OpenTelemetry receiver** button moved into its card as **Receive OpenTelemetry**, the name it has everywhere else.
- **Follow a value, and mark moments in the Logs table**: right-click a cell and choose **Color by this value** to tint every row with that exact value, such as one `requestId`, in the next unused highlight color; it is listed in **View → Highlights** like a search rule and removed with **×**. **Add marker** in the same section, or **m** in the table, draws a divider at the current time, and Logline adds one when you save a workspace file (**Saved checkout.ts**, turn off with `logline.markers.onSave`) or run a command, task, or debug configuration again (**Run restarted**). Right-click a marker to remove it or to **Show logs after this**. Markers are never exported or shared. Time ranges can now be open at one end: `timestamp:[2026-12-13T10:42:00Z TO *]`.
- **Share with agent is now Ask agent**: the button opens a panel that leads with things to hand an agent, **Fix errors in view**, **Verify my last change**, **Why is this slow?**, and **Reproduce production error** (listed once you allow agents to fetch from a connection), one line each, each sharing first if nothing is shared and naming the matching skill. Below them, **Sharing** says whether it is on, with **Start sharing** or **Stop sharing** and what agents can read (**Specific runs** says that later commands stay private); **Agents and connections…** opens the AI tab's **Sharing**, where the agents and connections now live. While sharing, the button says which agent reads, such as **Shared · Claude Code reading** with a green dot. Error rows show **Fix** beside the message when pointed at or focused. Shift or Cmd/Ctrl click (or Shift+Up/Down) picks several rows, closing the row open in the inspector (on macOS, Ctrl click picks a row rather than opening its context menu), and a bar offers **Send to agent**, which shares their runs and hands over their event ids, and **Copy** as redacted JSON Lines; Escape clears the pick. While a fix handed to an agent is open, a banner above the table shows where it stands, with **Show error**, **Send back**, and dismiss.
- **Add logs is a grouped picker**: under **On this machine** it offers **Run a command…**, **Manage servers…**, **Follow a log file…**, **Open a browser…**, **Receive OpenTelemetry**, **Show agent sessions…**, and **Import logs…**, and under **Remote**, **Log service…**, **CI system…**, and **Query a database…**, each with an icon and a one-line description. The three remote items open the connection form with only that kind of store, and a **Show all types** link. In the Sources rail, the lone **Add connection** link under Local is gone: a **Remote** group is always shown, with **+ Connect a log service, CI, or database** until you have a connection, and a database's row shows **SQL** without pointing at it. The connection form's tab reads **New connection** with an **x** that closes it, and the form is titled **Query a database** for a database.
- **The Traces tab is now Requests, and fills from plain logs**: it lists each operation your app served, such as `GET /orders/*`, with its count, errors, p50, p95, and share of request time, worked out as in Analyze from messages like `GET /orders/1 200 12 ms`, `method` and `path` fields, and logs that share a `requestId` or `traceId`, with no OpenTelemetry needed. Click a column heading to sort. Choose an operation to list its newest requests, with their time, status, duration, request or trace id, and services. A request with spans opens its waterfall in the inspector, with **Log timeline** beside it; one without spans opens a timeline of its logs, each with its level and how long after the request began it came, and a log opens the logs around it. The services rail, **Only requests with errors**, and **Slower than 1 s** narrow the list. With no requests yet the tab says what makes them appear; with requests but no spans, a line at the bottom offers **Receive OpenTelemetry**. **Requests** on an operation in Analyze opens this tab with the operation chosen, and its slowest trace when it has one.
- **Fewer, tidier toolbar controls**: the **Columns** and **Highlights** buttons are one **View** button whose popover has a **Columns** section and a **Highlights** section. **More actions** is grouped under **Logs** (**Copy filtered results**, **Export logs…**, **Break on matching logs**, **Clear logs**) and **Logline** (**Settings**, **Help**, **Take the tour**, **Send feedback…**, **About Logline**), and **Manage servers…** moved to the Sources rail's **Add logs** menu, after **Run a command…**. The toolbar's icon buttons share one size.
- **The My changes button is removed** from the Logs panel's top row. Type `changed:true` in the search box to see only logs from code you changed since the last commit; it is now offered in the search suggestions in a git repository.
- **One welcome, inside the Logs panel**: installing Logline no longer opens two first-run screens. The **Get started with Logline** walkthrough stays on VS Code's Welcome page but no longer opens by itself over the Logs panel, and the panel's welcome is no longer a dialog that had to be answered first. It sits in the empty table, says whether capture is on, and leads with **Run a command…**, beside **Open a log file…**, **Add a connection**, and **Set up for my agent**; it fits a short panel docked under the editor and the narrowest side bar. **Capture my terminals** shows only while capture is off, in the panel and in the side bar's **Run** view, which also leads with **Run a command…**. The tour is offered once your first logs arrive, with **Take the tour** or **Not now**, so it has rows to point at, and the offer stays until it is answered. The welcome and the offer show in the window that installed Logline only. On a remote host such as a Codespace, where the panel does not open by itself, the walkthrough still opens on install. **Import logs…** and **Receive OpenTelemetry** are in **Add logs**, and **Open a browser…** in **Add logs** and **More actions**, as before.
- **The side bar is three views**: the Overview page is replaced by **Run** and **Needs attention**, native VS Code views, and **Agents**, in the Logline Activity Bar container, so each can be collapsed, resized, or moved like any VS Code view. **Run** is one list of what the workspace can run, which stays put as things run: each script's line shows its newest run in place, a play icon before it ran, a dot while it runs, a cross when it failed, or a check when it is done, with its local address or how it ended, and **Open in Browser**, **Restart** or **Run Again**, and **Stop** on hover; runs started some other way follow. **Needs attention** lists fixes handed to an agent (**Fixing**, **Fixed**, **Not fixed**), the three largest error groups with **Fix**, each with how often it happened and the run it came from, such as `×3 · dev`, and its message cut to what tells it apart, such as `ECONNREFUSED 127.0.0.1:5432` (the tooltip has all of it), failing requests, parts of Logline that need attention, and memory once the logs use 80% of the limit, or says **Nothing needs you**. **Agents** is folded by default, with its summary in its header, and **Needs attention** starts taller than **Run**. The Sources list, Requests list, and Capture & usage are gone from the side bar: use the Logs panel's **Sources** rail and **Analyze** → **Requests**.
- **An error chosen in Needs attention is named in the Logs panel**: the search box shows one chip such as **Error: ECONNREFUSED 127.0.0.1:5432** in place of a bare query such as `id:4821`, with the query in its tooltip; choose the name to edit the filter. When the group's errors came from one source, the **Sources** rail selects it too, so both sides show the same thing.
- **A simpler AI usage item in the status bar**: it shows today's tokens across the agents, such as `64.2M tok`, then Codex's fullest plan limit once Codex usage is on, such as `Codex 38%`. Clicking it opens the **Agents** view. The hover is a short **AI usage today** table, one row per agent and the app's own LLM calls; the **Copilot** row shows only its tokens, no longer how many sessions they came from. The **Min**, **Medium**, and **Max** levels, the `logline.aiUsage.detail` setting, and **Logline: Set AI Usage Detail in the Status Bar** are gone, and so are the hover's **Open Logs**, **Agent sessions**, and **Settings** links.
- **Sharing with agents is quieter and lasts**: sharing no longer shows a notice; the **Agents** view shows it. Once you share everything in a workspace, a reloaded or reopened window of it shares again from its start until you choose **Stop sharing**. Adding or removing workspace folders, or trusting the workspace, no longer stops it (a share of chosen runs still ends).
- **A fuller Agents view**: a search across the view matches session titles, models, and agents as you type, with the matches marked. Chips keep only **Active** sessions (those working in the last 10 minutes) or hide an agent, and **Recent** or **Most tokens** sorts them; the chips and sort are remembered for the workspace, and a line says what they hide, with **Clear**. Each agent shows today's tokens (Claude Code with the share read from cache) and, for Codex, a bar for each plan limit with the percent used and when it resets, yellow from 75% and red from 90%. Each session shows its title and tokens, then its model, such as `Opus 4.5`, when it was last active, and a bar of its tokens against the largest session in the agent's colour, with a green dot while active; up to five per agent, then **Show N more**. Choosing a session shows its run in the Logs panel. The sharing line opens the Logs panel's **Share** panel, **Set up** shows only while no agent is set up, and **All sessions in Logs** ends the list; the view's title has no buttons of its own.
- **The tour and the walkthrough lead to the side bar**: the tour's last card says what **Run**, **Needs attention**, and **Agents** do, with **Open side bar**. The **Get started with Logline** walkthrough's first step is **Run your app**, with **Run Your App…**, which lists what the workspace can run, beside **Turn On Terminal Capture**, and its tour step lists all eight stops. The guide's cards describe the three views.
- **Anonymous usage counts cover this release's new places**: what is done in the side bar's **Run**, **Needs attention**, and **Agents** views by name (such as showing an error, a session, or a request, or restarting a run), choosing the AI usage item in the status bar, adding a marker or showing the logs after one, coloring rows by a value apart from highlighting a search, choosing a section of the AI tab, showing, reviewing, or dismissing a fix handed to an agent, changing the **Agents** view's chips or sort, and opening the side bar from the tour's last card. None of them carries a value, search, name, path, or command; [PRIVACY.md](PRIVACY.md) lists them.

### Fixes

- Regular expression searches keep working in a long session. After some thousands of different patterns, such as a regular expression typed a key at a time in many searches, every one was reported as *Unsupported or invalid regular expression syntax* until the window was reloaded.
- A highlight added or removed colors the Logs table's rows at once. It waited for the next log line to arrive, or, with the pointer on the table, for the pointer to rest for two seconds.
- The search box in the Logs panel's tab row no longer sits on the line under the tabs.

## 1.26.1 — 2026-12-08

### Changes

- The MongoDB and MySQL drivers bundled for connections are updated to their latest patch releases.

## 1.26.0 — 2026-12-08

### Changes

- **Fix with your agent, and see it proven**: once an error is handed to an agent, with **Fix**, in the Overview or anywhere else, it gets a row at the top of the Overview's **Errors**, in place of its own, that follows the fix in one line: the files saved since, the run that checks the fix, and the result. When the error came from a run that has ended and that Logline can start again, such as `npm test`, Logline runs it again by itself four seconds after the last save. **Fixed** says the error did not happen in that run and whether anything else failed, with **Review** to see the changes; **Not fixed** says how often it happened again, with **Send back** to the same agent. Choosing the error shows its events.
- **Run your app from the Overview**: a new **Run** section, first in the Overview, starts what the workspace can run with its logs captured, with no shell integration needed: the scripts in `package.json` (run with npm, pnpm, Yarn, or Bun, as the lockfile says), launch configurations, shell and process tasks in `tasks.json`, services in a compose file, and saved servers. Before anything is captured, the Overview offers one button for the likeliest, such as **Run npm run dev**, above the rest grouped by the file they were found in. Once something runs, **Run** lists the newest run of each command, task, and debug configuration, running ones first: whether it runs, how long it has run or how it ended (`exited 1 · 2m ago`), its errors, the local address it printed, such as `localhost:5173`, to open in the browser, and buttons to restart or rerun it and to stop it. **Run…** in its header lists everything that can be run, and **Run another command…**. Anonymous usage counts say when a run is started there, from what kind of file, whether it ran before, and whether nothing was captured yet; [PRIVACY.md](PRIVACY.md) lists it.
- **Fix opens a new Claude Code or Codex session**: with the Claude Code or Codex extension installed, handing an error to either agent opens a new session in the extension with the prompt, in place of the CLI in a terminal. Claude Code shows the prompt in its input for you to send; Codex puts it in a new chat's composer, and on the clipboard too, with a notice saying so in case its chat is empty. Without the extension, the CLI still starts in a terminal.
- **A fix moves on when the agent edits files**: Claude Code and Codex write their edits to disk without the editor saving them, so a fix could stay on *waiting for changes*. Logline now also counts files written on disk, and runs the failed command again once the edits stop. What is not an edit is left out: files git ignores, hidden folders such as `.git` or `.claude`, dependency folders, build, coverage, and log folders at the top of the workspace or of a package (so `src/logs/logger.ts` still counts), logs, databases, and lock files, files outside the workspace, and what the run Logline started to check the fix writes in its first minute. A save in the editor always counts.
- **Claude Code and Codex are offered once their extension is installed**: handing an error to an agent listed Claude Code and Codex only after **Connect Claude Code or Codex**. They are now offered whenever their VS Code extension is installed, and choosing one that is not connected yet connects it first, with the usual confirmation, then opens its session.
- **Node crashes from newer Node versions are one error**: an uncaught error from Node 22 or later, such as a failed `assert`, was split into one error per line, with entries like `}` and `actual: 0,` in **Errors**. The crash is now joined across its blank lines and a message of several lines, such as a long assert diff, and frames Node colours when colour is forced are joined too; another program's lines printed right after a crash header are not taken into it.
- **The Overview's Errors and Requests are your app's own**: a failed tool call in a Claude Code or Codex session, such as a `cat` of a missing file, was listed under **Errors**, and paths the agent quoted, such as `/new`, under **Requests**. Agent sessions now stay under **AI usage** only, and their errors leave the status bar's error count, the errors it and **Show Errors** open in the Logs panel, and the errors **Logline: Fix an Error with an Agent** offers too. They are told by their source, so an app's own log with a `kind: agent` field is still the app's.
- **See your app's requests in the Overview**: a new **Requests** section, after **Errors**, lists the requests your app served as it logs them, newest first, grouped like `GET /orders/*`, each with its status, coloured only for a client error or a failure, how many times it was served, and how long it took. **Failed** narrows it to requests that returned 500 or more or logged errors, and **Slow** to those that took a second or longer. Choosing one opens the Logs panel on its logs, and its trace button opens its newest trace.
- **The Overview shows your errors, not counts the status bar already has**: a new **Errors** section, after **Run** at the top of the Overview, lists the three largest groups of retained errors, each with its count and a **New** mark when it first appeared recently, in place of the log and error counts under **Capture & usage**. Choosing one opens the Logs panel on its events, its **Fix** button, a small button in the theme's secondary button colours, hands it to an agent, and **Show all** opens every error group in **Analyze**. Agent sessions are no longer listed under **Sources** as well as under **AI usage**; when they are all a window has, **Sources** says so and offers to capture terminals or open a log file instead of *No sources yet*, and **AI usage** drops its **Today** group: today's tokens are in the status bar's AI usage item.
- **Capture & usage lists only what needs attention**: a **Needs attention** heading appears only when a part of Logline needs a fix, with the fix, rather than a **Status** heading counting what works or is off, such as `4 fine · 1 off`. **Show status** still lists every part. Memory takes one line, such as `9 MB of 64 MB · 14%`, with its bar.
- **Copilot in the AI usage hover**: while agent sessions are on, the status bar's AI usage hover has a **Copilot** row with the tokens of the Copilot sessions active today and how many there were.
- **Fix, wherever an error is shown**: **Investigate** is now **Fix** in the Logs panel too, on Analyze's error groups and an open error, as **Fix with agent** in the editor's quick fix, and as **Logline: Fix an Error with an Agent**. **Show all** in the Overview's **Errors** opens **Analyze** on every error group, each with its **Fix**, leaving out agent sessions' errors, rather than the list of error lines. **Still failing** offers **Send Back**, which hands the error back to the agent it went to, in place of **Investigate Again**.
- **Search by level, and past it**: `level:>=error` finds errors and fatals, and `level:<warn` the quieter levels, with other names logs give a level, such as `warning` or `critical`, counted too. **Show all** and the status bar use it to open the app's errors as `level:>=error -serverId:agent:*`.
- Anonymous usage counts say when **Fix** was started from the Overview. [PRIVACY.md](PRIVACY.md) lists it.

## 1.25.0 — 2026-12-07

### Changes

- **Put the Logs in the side bar or an editor tab**: the Logs can now be in the secondary side bar beside your code, or in an editor tab, as well as in the panel. **Logline: Open Logs in Side Bar** and **Open Logs in Panel** move them and save `logline.preferredLocation`, which **Show Logs** follows; **Logline: Open Logs in New Tab** opens a tab without changing it. The side bar needs VS Code 1.104 or later; earlier versions can drag the Logs tab there. A request from the editor, such as **Show Errors** or a CodeLens filter, goes to the Logs you looked at last.

- **A Logline overview in the side bar**: the **Logline** icon in the Activity Bar opens an **Overview** of the window, with **Show Logs** in its title bar. **Capture & usage** shows the retained logs and errors, memory, and the lines of **Logline: Show Status** that need attention, each with its fix. **Sources** lists what is captured, switched between **Local** and **Connections**, each with whether it runs, its retained logs, and a stop button; choosing one opens the Logs panel filtered to it. Sources are grouped by kind, such as **Terminals**, **Commands and tasks**, and **Agent sessions**, in groups that collapse, and a toolbar filters them by kind, shows only running ones with **Live**, and searches them by name. **Add logs…** starts a command, follows a file, opens a browser, captures terminals, or shows agent sessions. **AI usage** shows Claude Code's tokens of today and Codex's fullest plan limit, while their usage is turned on, and each agent session that worked in this workspace with its tokens, tool calls, and failed calls, five at first with **Show 10 more**, in **Today**, **Sessions**, and **Sharing** groups that collapse like the Sources groups; choosing a session shows its run in the Logs panel. A toolbar over the sessions filters them by agent, sorts them by recency or by tokens, shows only the ones active in the last 10 minutes with **Active**, and searches them by title, agent, or model. It also says whether logs are shared with an agent, with **Share with agent** or **Stop sharing**, and which agents read them recently. **AI usage** stays on screen before anything is captured, and session ages move on with the clock. The Overview updates while it is visible, and the anonymous usage counts include opening it.

- **Anonymous usage counts say more about the Logs panel and agents**: they now count how a tab was opened (its tab, reopened where the panel was left, charting a search from the search box or an open event, the guide's **Show me**, or another way), what is done in **Analyze** (opening the logs behind a bar, value, or row of the Requests table, zooming, contrasting a window, Show more, opening a trace, and adding a series), previewing or fetching a connection's logs as panel actions of their own (they were counted as opening the Connection view, which now counts only its tab being shown), whether an agent connected through Logline's MCP server asked for its tools, whether logs were shared then, adding a highlight rule or pinning a row, and which tab the panel showed when its own script failed. None of them carries a value, search, name, path, or command; [PRIVACY.md](PRIVACY.md) lists them.

- **Build provenance on each GitHub release**: every release attaches `logline-<version>.vsix.intoto.jsonl`, the signed provenance that records the workflow and commit that built the VSIX. Check a download with `gh attestation verify`, as "Verifying a release" in SECURITY.md describes.

- **One Logline icon**: the Logline icon in the Activity Bar and the log count in the status bar both show the Logline mark, `{…}`, so the two read as the same thing. The Logs tab keeps its own icon.

- **Watch a saved search**: the eye icon beside a saved search, in the Logs panel's **Saved searches**, counts the new logs that match it. The count shows in the status bar (` · 👁 N`); while the Logs panel is hidden, a notification offers **Show** or **Stop Watching**, at most every 10 minutes for each watched search. Showing the search starts its count again.

- **Highlight rows**: **Highlights**, beside **Columns** in the Logs panel, colors the rows that match a search with a bar at their left edge and a faint tint, in one of six colors. Add a rule from the applied search, from a query typed in the panel, or by right-clicking a cell and choosing **Highlight value**; a row takes the color of the first rule that matches it, as the search box matches. Up to 8 rules are kept, and highlighting never hides a row.

- **Pin rows**: **Pin** in the inspector, or **p** on a row, keeps an event in a **Pinned** strip above the table, whatever the filter or page. Choosing an entry opens it in the inspector, **×** unpins it, and the heading collapses the strip. Up to 50 pins are kept, and clearing the logs clears them.

### Fixes

- **The row limit of a GitHub Actions or GitLab CI search is described**: `logline.logServiceMaxRows` also limits how many job-log lines one search of a GitHub Actions or GitLab CI connection keeps (the newest 1,000 that match, by default), and its description now says so. The usage reference also gains a table of every command and the range each numeric setting accepts.

## 1.24.0 — 2026-11-30

### Changes

- **Quieter errors notification**: the "Logline caught N errors" notification now appears only for a run that logs an error not seen before in the window, so rerunning a command that fails the same way no longer repeats it. Closing it without an answer twice stops it for the rest of the window; **Don't Show Again** still turns it off for good.
- **Late shell integration in usage data**: a terminal whose shell integration starts after the first ten seconds, once it has been counted as having none, is now reported again as having it, marked late.
- **Analyze lists expand on demand**: error groups, log patterns, status codes, and the top values of each field show a first page, with a **Show N more · M left** footer and **Show less** to fold them back. Rows beyond the first page are fetched only when asked, and how far each list is expanded is kept when Analyze refreshes. Expanded lists scroll within their section. Lists longer than the cap (200 patterns, 100 error groups, 50 values per field) end with a note to narrow the search.
- **Crosshair on the Analyze charts**: hovering or focusing the volume or latency chart shows a crosshair in both charts at once, with a tooltip giving the time range, errors, warnings, other logs, and average and p95 latency. Left and Right arrows move it, Home and End jump to its ends, and Escape hides it.
- **Jump to a section in Analyze**: a bar at the top lists the sections with data (Volume, Latency, Errors, Status, Fields, Patterns) with their counts, and each one scrolls to its section. Each section header collapses its section, and collapsed sections are remembered across reloads.
- **Filter and sort error groups and patterns**: Error groups and Log patterns have a filter box and a sort by Count, Newest, or Last seen. They apply to the rows already loaded.
- **Copy Analyze sections**: the ⋯ menu on Error groups, Log patterns, Status codes, and each top-field section copies it as a Markdown table or CSV. **Copy summary** copies the summary tiles and the top 5 error groups.
- **Zoom into a window in Analyze**: drag across the volume chart and choose **Zoom** to analyze only that window, without leaving the tab. While you drag, the selection says how long it lasts (`5m 12s`). A breadcrumb above the charts, `All › 10:42–10:47 › …`, names each window zoomed into, with **Back** (or Escape) to go out one level and **Reset** to show all the logs again. Refreshes as logs arrive keep the window. A reloaded panel starts from all the logs.
- **Gaps in the logs**: Analyze finds the longest silences between logs, each longer than ten times the usual spacing between them and than five seconds. The five longest are hatched on the volume chart, named in its tooltip, and listed under it, as "No logs for 42s at 10:44:03"; choosing one zooms in to it, with a little time on either side. Agent analysis (`logline_analyze_logs`) returns them as `gaps`.
- **Requests table in Analyze**: when the logs name at least three requests (`GET /api/orders` in a message or `method` and `path` fields), a Requests section, placed after Latency, lists latency and errors for each operation, with ids in paths collapsed so `/orders/123` and `/orders/456` are one `GET /orders/*`. Columns are Operation, Count, Errors %, p50, p95, and % of all request time, and a column heading sorts the rows by click or keyboard. A row shows that operation's logs, **Trace** opens the operation's slowest trace in the Traces tab, and the section copies as Markdown or CSV like the others. The 10 operations with the most request time show first, with **Show more** up to 50. `logline_analyze_logs` returns the same `operations` to agents.
- **What sets errors apart**: a section in Analyze, after Error groups, lists the field values far more common among errors than in the other logs, such as `region = eu-west` on 92% of errors against 18% of other logs. Each row shows both shares as paired bars and how many times more common the value is, and a click shows its logs. Analyze looks at the source, the fields in Top values, the request operation, and any other field on at least a fifth of the errors with no more than 50 values; a value is listed when it is on at least 30% (and 5) of the errors and twice as common as elsewhere, up to 8. Drag across the volume chart and choose **Compare window** to see what sets that window apart from the rest instead, its level included; the breadcrumb names the window, with **Stop comparing**. A jump-bar chip, **What's different**, leads to the section, which copies as Markdown or CSV. `logline_analyze_logs` returns it to agents as `contrast`.
- **Chart any search or field over time in Analyze**: **+ Series**, in the Volume section's header, opens a small form, right under the volume chart, to chart a search (the current one to start with) or the average, p95, or largest value of a numeric field, such as `p95 durationMs`, among the logs a search matches. The form opens in view, with its section expanded and the search box ready to type in, and keeps what you typed when it is opened again. Each series is a small line chart right under Volume, above Latency, on the same time axis, with unusual spikes marked and its value in the crosshair's tooltip; its key has **Edit** and **Remove**. **Chart over time**, beside a pattern, a status code, a top-field value, or a row of What sets errors apart, charts that row's search in one click. The same button is in the Logs search box, for the current search, and beside each field of an event in the inspector, for that field's value; both open Analyze with the series. A series matches exactly the logs the same search shows in Logs, and one whose search cannot be read says why. Up to 6 series are kept with the panel, sent with every analysis, and listed in the jump bar as **Series N**.

### Fixes

- **Tidier Analyze controls**: the sort switch above Error groups and Log patterns is the same height as its filter box, and the chosen order is filled rather than outlined in blue. **Investigate**, **Trace**, and **Chart over time** beside a row are quiet outlined buttons in every theme.
- **An empty Logs panel says when a terminal cannot be read**: with capture on, a terminal whose shell integration did not start, such as PowerShell when its execution policy blocks scripts, or Command Prompt, sends nothing to Logline. The empty Logs panel used to say only to run your app in a terminal. It now says which terminal cannot be read and the likely cause, with **Run a command…**, which captures a command without shell integration, and **How to fix it**, which opens VS Code's page on shell integration.
- **Failures in the Logs panel can be found and fixed**: when the panel's own script fails, its anonymous usage report now includes the error's built-in type (such as `TypeError`), whether it was a rejected promise, and the line and column in Logline's bundled panel script, so the failure can be traced to Logline's code. Its message and stack are still never sent. Chromium's ResizeObserver loop notice, which is not a failure, is no longer counted as one. [PRIVACY.md](PRIVACY.md) lists the new fields.
- **Error groups and patterns with runs of spaces show their logs**: clicking an error group or a log pattern in Analyze whose message has two or more spaces in a row, such as an agent's `Bash  cat …  exit 1` tool call, now shows its logs, and only its logs. Before, its search ran the words together and matched nothing. Its search now allows any whitespace between words, tabs included, so it also finds members of the group spaced differently from the first. An error group keyed by where it was thrown finds each of its messages, not only the first. Editor links to logged errors, and runtime errors, find their logs the same way.
- **Analyze fits a narrow side bar**: Analyze no longer scrolls sideways when the Logs panel is in a narrow side bar. Its charts and sections narrow to the panel. In a side bar, an error group's or pattern's message takes its own line, so it is no longer cut to a few letters. In the narrowest side bar, a row keeps its count and message, with **Investigate** below them, and the Requests table scrolls sideways within its own section. A jump-bar chip now brings its section to just under the bar, however many lines the bar wraps to. The times under a narrow chart thin out to every other or every third, so they no longer run into each other.
- **Readable in every theme**: error, warning, and success text in the Logs panel (log levels, failed spans, the Clear logs item, form messages, issue counts, the Live button) now uses VS Code's list colours for them, which read in Light Modern, where the old ones were too faint. The quieter text of a selected Sources or Traces row, the selected row, step, or menu item in Light High Contrast, and the author card in the About dialog in high contrast themes are readable too.
- **Screen readers**: tabs, Share with agent, and the level filter keep their names when a narrow panel shows only their icons, and the Service box keeps its label after its tooltip has shown. The level filter, Help, and the issues chip are named with the words they show. The trace waterfall is announced as a tree grid, so its open span reads as expanded; the bars of the Analyze volume chart can be reached; and the active filters are announced as a group.
- **No more "[object Object]"**: when a connector's error, a sample row, a metric series name, an exception frame, or a debug variable holds an object where text was expected, Logline now shows it as JSON.
- **Terminal output keeps its lines**: an empty write after a line that ended in a carriage return no longer drops that line, and an escape sequence left open at the end of a line now ends there however the terminal splits its output, instead of hiding the next line when both arrive in one piece.

## 1.23.0 — 2026-11-27

### Changes

- **Exception snapshots**: when a debug session (F5) stops on an exception, Logline records what the program held as an event of its own in the session's run: the exception's type and message and the locals of the innermost frames in your own code (up to 3 frames, 2 levels deep, about 4 KB, always redacted), searchable as `locals.<name>`, such as `locals.total:>10`. It only reads while the debugger is stopped and never pauses or resumes the program. The runtime-error mark on the line that raised the error adds the locals to its Problems entry and hover. Turn it off with the new `logline.exceptionSnapshots` setting (on by default).
- **Local test failures in the editor**: when a captured run of a test command (`npm test`, `npx vitest run`, `pytest`, `go test`, `cargo test`, `dotnet test`, `mvn test`, `./gradlew test`, and similar) finishes in a terminal or a Logline task or server, Logline reads its output for the tests that failed, in Vitest, Jest, node:test and TAP, pytest, go test, Maven Surefire, and dotnet test formats. Each becomes an error event (`kind:test-failure scope:local`) and is marked on the test's line, inline and in the Problems panel, as `✕ <test> · failed locally · <command> · 12s ago`, following `logline.runtimeErrors`, with quick fixes to run the command again, show it in Logs, investigate with an agent, or break there next time. When a later run of the same command passes a test that failed before, its mark clears and the status bar says `✓ 1 test fixed since the last npm test`
- **Inline values**: with the new `logline.inlineValues` setting (on by default, needs `logline.logLenses` not `off`), every log statement that produced retained events shows what it logged last at the end of its line, in faded italic text and in the error colour when the latest event was an error or fatal. It is the fields a JSON event added beyond the ones loggers add to every event, the `key=value` pairs of a logfmt event, or the values that filled a plain-text message's placeholders, always redacted and cut to 60 characters. A line Insert Log wrote shows its value named, as `order = {"id":42}`, and its CodeLens keeps the counts only. Hovering a statement lists its latest values with **Show in Logs**, **Copy value**, and **Break here**, which adds a breakpoint on the statement.
- **Terminal capture on by default**: `logline.captureTerminals` is now `true`, so commands you run in a VS Code terminal show up in the Logs panel without turning anything on. On a remote host, such as a Codespace or an SSH machine, it stays off, and a value you set in user, workspace, or folder settings always wins. The first time a command is captured because of the default, Logline shows one notification, once per profile, with **Show Logs** and **Turn Off**, which sets the setting to `false` in your user settings; what is captured stays on this computer. The offer to capture, with **Capture in This Workspace** and **Capture Everywhere**, now appears only when capture is off.
- **GitHub Actions connection**: search the logs of the CI jobs that failed in a GitHub repository beside your local runs. Choose **GitHub Actions** in **Add Connection**, enter the repository and optionally a branch (the branch checked out in the workspace when empty); it signs in with the GitHub account VS Code is signed in to, and Logline stores no token. A search reads the newest 10 failed runs of the branch in its range and the log of each failed job, with each line's step, colours removed, and the job as the **Service**. Each failed test in Vitest, Jest, node:test, pytest, go test, Maven Surefire, and dotnet test output is also an event (`kind:test-failure`) with its test, file, and line. A test that failed in CI is marked on its line in the editor, inline and in Problems, as `✕ <test> · failed in CI #<run> · <job>`, including when the runner names compiled output, where the mark goes on the matching file under `src`. **Investigate with agent** on it tells the agent the test failed in CI and to fix it and confirm locally. Comparing a CI run with a local source matches failed tests by name: **Reproduced**, **Fixed locally**, **Not seen locally**, or **New**.
- **GitLab CI connection**: search the logs of the CI jobs that failed in a GitLab project, on gitlab.com or your own GitLab, the same way as GitHub Actions. Choose **GitLab CI** in **Add Connection** and enter the project as `group/name` (with any subgroups) or its address, which also names your GitLab; optionally a branch (the checked-out one when empty) and an access token with the `read_api` scope, kept in VS Code secret storage. A public project needs no token. A search reads the newest 10 failed pipelines of the branch in its range and the log of each failed job, leaving out jobs allowed to fail, with each line's section as its `step`, and each failed test as an event that is marked on its line in the editor.
- **CI systems apart in Add Connection**: **What are you connecting?** lists GitHub Actions and GitLab CI under **CI system**, between the log services and the databases, instead of among the log services.
- **Agent sessions**: with `logline.agentSessions.enabled` on, what Claude Code, Codex, and GitHub Copilot did in your workspace in the last day shows beside your app's logs. Copilot covers Copilot Chat in VS Code and the Copilot CLI, as one **Copilot** source; a Copilot Chat tool call you denied is a warning. Each agent is a source in the rail and each session a run, and each prompt, tool call, and reply is a log line with its command, file, exit code, and duration; a failed tool call is an error, with the end of its output. Search `kind:agent level:error`, `agent:claude-code tool:Bash exitCode:>0`, or `agent:copilot tool:run_in_terminal`. It is off by default; **Logline: Show Agent Sessions**, the **Agent sessions** link in the AI usage hover, and **Show** on the row the Sources rail adds under **Local** when an agent worked in the folder in the last day (*Claude Code · 3 sessions in this folder*) ask first. **×** on that row stops offering it in that folder, and **Show agent sessions…** in **Add logs** stays while they are off. Removing an agent's source stops reading it and offers it in that row again; **Show**, the **Add logs** item, or the command brings it back. Everything is read on your machine, and a session shows nothing until it says it worked in an open folder. A tool call's inspector has **Logs during this call** (your app's logs from a second before to a second after it), **Open transcript**, and **Run in terminal**, which pastes its command into a new terminal without running it, when the log has all of it; each session's run in the rail shows how long it ran, its tools, and its failures, such as `2h 14m · 42 tools · 3 failed`, and its tooltip lists the run's status, its tokens in, out, and from the cache, its model, and its folder, one labelled line each, with no heading. **Clear logs** clears agent events too: a session goes on from what the agent does next, its run counting only that, and an ended session that resumes appears again. To read sessions in full again, the reload icon on a session's run reads that transcript again from its start, the one on an agent's source reads all its sessions, and **Logline: Reload Agent Sessions** reads every agent's, including ended sessions a clear removed.
- **Claude Code usage in the status bar**: **Logline: Show Claude Code Usage** (`logline.aiUsage.claude`) adds Claude Code's tokens of today to the AI usage item, such as `Claude 1.4M tok`, with the share read from the prompt cache in the hover. Claude Code does not record its plan limits, so there is no Claude percentage and Codex's fullest limit still leads the item. It is off by default and asks first.
- **Calmer log list**: INFO levels are no longer bold blue, so warnings and errors stand out, and error rows are faintly tinted. The Time and Level columns start narrower, leaving more room for the message, and the status bar's page arrows show at their full size again. With no connection yet, the rail shows one **Add connection** link, whose tooltip says what a connection is, instead of a **Connections** heading with a **+**, a grey button, and an **i**.
- **Investigate**: hand one error to an agent from the **Investigate** button on an error group in Analyze, the **Investigate** action on an open error, the **Investigate with agent** quick fix on a runtime-error mark, or **Logline: Investigate an Error with an Agent**. The agent gets a prompt naming the error, the event to start from, and the search for its other events, and is asked to find the cause, fix it, reproduce it, and confirm with fresh logs; Logline shares the event's source first when it is not shared yet. Choose GitHub Copilot, Claude Code or Codex (connected with **Logline: Connect Claude Code or Codex**), or copy the prompt for another agent. Afterwards Logline watches the error's source and says **Still failing** when the error happens again, or **Fixed locally** when, after a source file is saved, a new run finishes without it.
- **Runtime errors in the editor**: the line of your code that raised a captured error is marked with the error, how many times it happened, and how long ago, after the line and in the Problems panel. Logline finds the line from the error's stack trace, skipping frames in dependencies and the runtime, including paths from containers and other machines. Its quick fixes show the error's events in the Logs panel or add a breakpoint on the line. Editing the line hides the mark until the error happens again. `logline.runtimeErrors` shows errors in the Problems panel only, or turns this off.
- **Insert Log**: **Logline: Insert Log** (Ctrl+Alt+L, Cmd+Alt+L on macOS) adds a log line for the selected expression, or the name at the cursor, at each cursor, using the logging call the file already uses and a quiet level, with the value as a field where the logger supports it. Each inserted line ends in a `// logline` comment (`# logline` in Python and Ruby). Once an inserted line has logged, its CodeLens leads with the latest value, such as `order = {"id":42} · 3 hits · last 1s ago`. **Remove Inserted Logs in This File** and **Remove Inserted Logs in Workspace** delete the marked lines; the workspace command asks first, and a button in the Source Control view runs it while there are inserted lines to remove.
- **Search the Service list**: a connection's **Service** list is now a box you type in to narrow the list of services under it, instead of scrolling a long list. Pick one with a click, or with Up and Down and Enter; press Enter to choose what you typed, clear it for any service, or press Escape to keep the one chosen.

### Performance

- The Logs panel's script is minified, so the panel loads about half as much code (about 240 KiB instead of 440 KiB).
- Searches with a regular expression are much faster, and still give the same results. Over 50,000 logs, `/request\s4\d{3}\b/` takes about 40 ms instead of about 750 ms. An expression whose matches have a bounded length runs on the JavaScript engine, written so that it means what RE2 means. Any other expression is passed to RE2 only for logs that contain the text every match must have, such as `"status":5` in `/"status":5\d+/`. A search no longer compiles its expression again on each refresh.

### Fixes

- Anonymous usage counts send less and say more: how long activation took is part of the activation event rather than one of its own, and a batch PostHog does not accept is tried three times rather than twice. They now also count the kind of debugger a session used, local test runs and their runner, exception snapshots, Insert Log's language, where Investigate was started, which agents were set up when logs were shared, and whether terminal capture is on only by default. None of them carries a value, name, path, or command; [PRIVACY.md](PRIVACY.md) lists them.
- Anonymous usage counts also say why a session captured nothing (commands run while capture was off, and terminals without shell integration, with which PowerShell and whether the setting is off), when a command, the panel's script, or activation fails (by area and command id), how long the panel's larger views take, whether an agent read the logs after Investigate, how many statements show inline values, and the first time each new feature is used. Removing Logline sends one last event with how long it was installed. None of them carries a value, name, path, or command.
- In Windows PowerShell, a typographic single quote (`’`) in an error message or a path no longer ends the quoted text of a command Logline puts in a terminal, so the rest of it cannot run as a command. This covers the commands that start an agent to investigate an error and that register Logline with an agent.
- The Sources rail lists a source's runs newest first, so the run you just started is at the top under **All runs**. Agent sessions were listed in the order they were first read, so a new chat could land at the bottom.
- Clicking the selected source in the Sources rail again hides its runs, and clicking it once more shows them, so a source with many runs, such as an agent's sessions, can be folded away. Hiding them while a run is selected shows the whole source's logs.
- With **Datadog syntax** on, a `service:` filter left in the search box naming another service no longer hides every log a run fetches: **Run**, **Tail**, and choosing a service remove it. A `service:` filter is only removed when it names one service that the Datadog query's one service does not contain: a name with a space counts as one name, and a filter or query that uses OR or NOT, a wildcard, or a group is left alone. When a run sent with **Datadog syntax** fetched logs the filter hides, the table says how many were fetched and that the filter hides them, rather than *No matching rows*.
- Choosing a service when the query has a group such as `service:(a OR b)` replaces the whole group, instead of leaving part of it behind. A group missing its closing parenthesis no longer takes the terms after it with it.
- Choosing a service keeps a filter typed in the search box but not yet entered, with **Datadog syntax** on or off. A typed filter that is not valid stays in the box, saying why, and the service is still chosen.
- The search box's suggestions and the **Metric query** bar's metric names can be picked with Up and Down and Enter, as well as with a click; the browser's own list ignored those keys in VS Code. Enter on a highlighted suggestion picks it rather than applying or running what is typed, Escape closes the list, and picking a metric name after an aggregation such as `avg:` keeps the aggregation. The highlighted suggestion stays highlighted when the list is refreshed, suggestions that arrive after you leave the search box no longer open a list over the panel, and Enter in the **Metric query** box closes the list as it runs.
- Choosing a filter while the pointer is over the log rows, such as a field's filter in a row, shows its results at once. They could wait up to two seconds, because the Logs panel holds new rows still while you point at the table; only rows that arrive for the filter already shown are held now.

## 1.22.2 — 2026-11-24

### Fixes

- A connection's controls (**Range**, **Run**, **Tail**, and the rest) keep their height above a long list of fetched logs, instead of being squeezed into a thin strip.

## 1.22.0 — 2026-11-23

### Changes

- **Span details in the waterfall**: click a span row in a trace's waterfall, or press Enter or Space on it, to open its details directly beneath it: service, kind, duration and self time, start offset, instrumentation scope, error message, every attribute kept for the span (the hover tooltip showed at most 24), and its events with their attributes. Up and Down move between span rows, and Home and End go to the first and last. Choosing an operation under **Where the time went** opens that span too. **Show this span's logs** filters Logs to that span, **Copy span ID** and **Copy span** (the span as JSON, redacted like exports) copy it, and the waterfall has **Copy trace ID**. Prompts and responses of GenAI spans stay in **AI calls**.
- **Analyze and Traces stay current**: while open, **Analyze** analyzes again when logs arrive or are cleared, and the trace list and an open waterfall refresh as spans and logs with trace ids arrive, each at most every five seconds, keeping your scroll position and focus. Spans that arrive late appear without reopening the trace, and **Analyze** waits while you drag out or hold a time window on the volume chart, so the selection is not lost.
- **Limits are stated**: the trace list says when more than the newest 200 traces are retained, and a waterfall says when its trace has more than the 500 logs it reads. Span rows shown in Logs no longer count against that limit or against the logs the list counts per trace.

### Fixes

- **A terminal that cannot be captured says so**: when a terminal's shell integration does not start, as in Command Prompt or in PowerShell with a restrictive execution policy, capture used to say it was on while nothing arrived. The capture status now counts those terminals, and Logline says it once a window with **Run Command**, which captures without shell integration, and **Learn More**.
- **Capture is offered for more than dev servers**: running a program or tests in a terminal with capture off, such as `python app.py`, `node script.js`, `npm test`, `pytest`, `go test`, or `dotnet test`, now offers capture too. Builds and installs still do not.
- **An agent that cannot reach your logs is said in the editor**: when Claude Code, Codex, Cursor, or another MCP client starts Logline's server in a folder no Logline window has open, each window says so once, with the agent and the folder, instead of the agent alone getting an error. An editor that does not fill in `${workspaceFolder}` for its agent now reaches the only window running Logline.
- **Analyze** says **Could not analyze these logs** with the reason when analysis fails, instead of staying on **Loading analysis…**, and the Traces tab shows a failure to load the list or a trace. Changing filters quickly no longer lets an older answer replace a newer one.
- **Analyze** shows the first 20 error groups with **Show all N** for the rest, which were not shown before. A status code that is not three digits is shown as plain text instead of a button that did nothing.
- A trace's waterfall narrows with a narrow inspector instead of scrolling sideways.
- The trace list reads trace ids from the newest 5,000 logs, as intended, where it read 1,000, and its count of traces includes those known only from logs.
- `logline_get_trace` no longer lets span rows shown in Logs use up the logs it reads for a trace.
- When a trace has more spans than the waterfall shows (2,000), logs of the spans left out are listed under **Logs of spans not shown** instead of being described as not linked to a received span.

## 1.21.0 — 2026-11-15

### Changes

- **AI usage in the status bar**: an item on the right of the status bar shows a small pie and the percentage of Codex's fullest plan limit used, such as `Codex 38%`. It takes the warning background at 80% and the error background when a limit is reached. Its hover shows each limit window with a bar and when the fullest resets, and today's Codex tokens, plus a **This app** row with the LLM calls and tokens of the app you are debugging, from the OpenTelemetry GenAI spans Logline already receives. `logline.aiUsage.detail` (or **Logline: Set AI Usage Detail in the Status Bar**, or the hover's **Min**, **Medium**, and **Max**) sets how much it says. **Logline: Show Codex Usage**, off by default and offered in the hover, reads the session files Codex keeps under `~/.codex`; nothing read is sent. The Logline icon stays in the status bar even with nothing to show, and clicking it opens the Logs panel. `logline.aiUsage.enabled` turns the item off.
- **Click anywhere in a row**: a click on any part of an event's row, such as its time, level, or a field, opens it in the inspector, not only a click on its message. The row's icon buttons keep their own actions, and selecting text in a row to copy it does not open it.
- **About Logline**: **More actions → About Logline**, or **Logline: About Logline**, opens a dialog in the Logs panel with the installed version, who made Logline, **What's new**, **GitHub**, **Report an issue**, **About me**, and **Sponsor Logline**, and the editor and system it runs on with **Copy** to paste them into a bug report.
- **An inspector beside the list**: clicking an event no longer expands it inside the table. It opens in an inspector beside the table, or below it in a panel narrower than 900 pixels, with the full message, its level, time, and source; **Surrounding logs**, **Trace**, **Open code**, **Break here**, **Copy**, and **Share with agent**; log doctor findings; exceptions; a list of its fields, each with **+** to show only that value and **−** to exclude it, which edit the search; and the raw event. The list is not paused while an event is open: live logs keep arriving and the selected row stays marked, so the **Live** button is now only **Live** or **Browse**. With an event open, **Up** and **Down** on its message move to the previous or next event, and **Escape** from anywhere in the rows, the **×**, or a click on the selected row closes it; focus goes back to the event's row. Drag the inspector's left edge to resize it, or double-click the edge to reset it; the width is remembered. The one-time tip above the table now says to click an event to see its details and actions beside the list, and goes away the first time an event is opened.
- **One top row, denser rows, and level marks**: the tabs, the search box with its filters, **Share with agent**, and **More actions** share one row when the panel is at least 1100 pixels wide, and the search takes a second row in a narrower panel. Tabs no longer show counts. Rows are as tall as the editor's list rows. An error or fatal row has a red mark at its left edge, and a warning a yellow one.
- **The Connection form shows one step at a time**: **Type**, **Connect**, **Logs** or **Log table**, and **Name** open one after another, with a list of the steps (beside the form in a wide panel, across its top in a narrow one) that marks finished steps and opens any step whose earlier ones are done. The footer has **Back** and **Next**, with a note on what the step still needs. A **Test result** pane holds the test button and its answer, and lists the tables, collections, or index patterns the test found. Each kind of store is a one-line card, whose **i** says what it is when pointed at or focused, and an **i** beside the form's title says what a connection is. With no connection yet, the Sources rail's **Connections** group shows only **Add connection**, with the same kind of **i** beside it. The form no longer needs long scrolling in a short panel, and nothing typed is lost between steps.
- **Narrow panels keep the message**: in a narrow panel, such as a side bar, the **Source** column gives way first, then field columns, then the **Level** column, and the time is shown to the second.
- **A quieter status bar and a Status panel**: on the left, the status bar shows the match count, the page arrows only when there is more than one page, and **No logs yet** when nothing is captured. On the right, **OpenTelemetry** shows only while the receiver runs or has failed, and the memory meter only when the logs use 80% or more of the memory limit. The check mark now opens a **Status** panel with rows for **Terminal capture**, the **OpenTelemetry receiver**, **Agents**, **Log issues**, and **Memory**, each with its switch or link, and a **Troubleshooting…** link that runs **Logline: Show Status**.
- **Log issues in the status bar**: while log doctor has findings, an **N issues** chip in the Logs status bar opens the **Issues** view, and the **Issues** tab shows only while that view is open. With no findings the chip is hidden, and the view stays reachable from the **Log issues** row of the Status panel.
- **Add logs from the Sources rail**: a **+** in the rail's header opens a menu with **Run a command…**, **Follow a log file…**, **Open a browser…**, **Import logs…**, **Add a connection…**, and **Receive OpenTelemetry**, which is left out while the receiver runs. **More actions** no longer holds **Import logs…** or **Open browser…**. It holds **Copy filtered results** (while a filter is active), **Export logs…**, **Break on matching logs**, **Manage servers…**, **Settings**, **Help**, **Take the tour**, **Send feedback…**, **About Logline**, and **Clear logs** last. **Send feedback…** opens the form with its **Suggest a feature** and **Vote on what's next** tabs, and replaces the two entries that opened them separately. The Command Palette commands are unchanged.
- **Traces and AI calls open in the inspector**: choosing a trace opens its waterfall in the inspector beside the list of traces, with **Show this trace's logs** to filter the table to it, and the inspector's **×** closes it. In **AI calls**, a call's conversation opens in the inspector with **Previous** and **Next** in its header and **Trace** and **Copy as Markdown** actions. The tab has a rail with **All calls**, **Models**, **Kind**, and **Errors only**; choosing a model shows that model's totals above the list, and a model and a kind replace each other. The table of models, the kind menu, and the **Errors only** checkbox in the header are gone, and the totals above **Analyze** and **AI calls** are one line of figures instead of tiles.
- **Browser capture**: **Logline: Open Browser with Capture** opens your app in a Chrome, Edge, Chromium, or Brave window and puts what the page does beside your server's logs, as a **Browser** source: console messages, uncaught errors with their stack, what the browser itself reports (a request blocked by CORS or a Content Security Policy), and network requests, each one line with its method, address, status, and duration. Each site a tab shows is its own source. `status:5xx` finds a failed request in the browser and the server error behind it in one search, **Analyze** counts the requests, and a request that carries a `traceparent` header links to its trace. An agent you share with reads the Browser source like any other, so it sees the console error and the failed request without a second tool, and the verify and triage skills now look there. The window has a profile of its own per workspace, so sign-ins to your app last between runs and your everyday profile is untouched. Logline only observes: it does not click, navigate, or run script, and it records no headers, cookies, or bodies. Close the window, or **Stop** the run, to end it. When another window on the same folder has its browser open, this one's gets a profile of its own. `logline.browser.requests` chooses page loads and API calls (the default), every request, or none, and `logline.browser.executable` names the browser. The command is also **Open a browser…** in the **Add logs** menu of the Sources rail and in an empty Logs panel. It needs Logline running on your own machine, not on a remote host.
- **The browser is offered when your app prints its address**: the first time a dev server you run with capture, such as `npm run dev`, prints a local address, such as `http://localhost:5173`, Logline offers to open it with capture. It does not ask again in a workspace once answered, stops after three without a yes, and `logline.browser.offer` turns it off.
- **Set up for your agent in one step**: **Logline: Set Up for My Agent** turns on terminal capture, shares what Logline captures, and connects the agent found in your editor: the Cursor, Windsurf, or Kiro agent, Claude Code, Codex, or Copilot. A confirmation that says every later window shares too, and the command that registers Logline, are still shown before anything happens, even when sharing one window was confirmed before or only chosen runs are shared. After it, every window on your profile shares from its start, so the agent finds your logs the next day too, until you choose **Stop sharing**. Logline offers the setup once when it finds an agent, and never on a remote host.
- **A status bar item** shows how many logs and errors Logline has captured, such as `128 logs · 3 errors`, once there are some. Click it to open the Logs panel, on the errors and fatal logs when there are any. The count follows retention. `logline.statusBar.enabled` hides it.
- **Errors while you are not looking**: the first time a run logs errors while the Logs panel is hidden, Logline says so, with **Show Errors**. It asks once per run and at most every 10 minutes, and **Don't Show Again** ends it.
- **Open in Logline** on a `.log`, `.jsonl`, or `.ndjson` file, in the Explorer's menu and the editor's title bar, shows the file in the Logs panel and follows what is written to it. **Capture This Terminal in Logline** is in a terminal's menu, and captures the terminal whose menu it was.
- **Capture is offered when a dev server starts** in a terminal while capture is off, such as `npm run dev`, `uvicorn`, or `docker compose up`: for this workspace or for every one. It asks once per workspace, and stops after three without a yes. It does not ask for a terminal you excluded from capture. In a window with no folder open, capture turns on for that window: the **Capture** toggle shows it and turns it off again, **Logline: Enable Terminal Capture** and **Disable Terminal Capture** work there too, and the window keeps what you set until the setting itself says the same. If capture cannot be turned on, Logline says why and asks again in a later session; the agent setup says when it could turn capture on for its window only.
- **An empty Logs panel** offers **Capture my terminals** as its main button, with **Open a log file…**, **Open a browser…**, and **Set up for my agent**, instead of only a sentence, and shows no table header.
- Usage counts now include when a browser capture starts and how the offer to open one was answered, never the address. They also include how the agent setup, the errors notification, and the capture offer were answered, and whether Logline was opened from the status bar, a file's menu, a terminal's menu, or the empty panel. See [PRIVACY.md](PRIVACY.md).

### Fixes

- A CloudWatch search stopped, or replaced by a new **Run**, while it waits to retry a request over the account's rate ends at once, instead of after the wait.
- Browser capture: removing a Browser source while its window closes no longer brings its logs back, and a request made by a frame embedded in your page, such as a payment form or a video, no longer moves the tab to that frame's site. When the browser is slow to report its first tab, Logline no longer closes the tab it opened for your app instead of the blank one. Opening the browser again while the last one closes keeps the workspace's profile and its sign-ins, and a profile left locked by a browser that was killed is used again instead of being replaced by an empty one. A browser that closes before Logline connects to it shows as a failed run, and the old browser exiting no longer marks a new one closed.
- Removing a source or a run no longer closes an event open in the inspector that is still kept.
- On a SQLite connection in an editor without built-in SQLite, a query that divides across lines with a comment after the `/`, such as `/ /* ratio */ b`, runs instead of being refused.
- The MCP server runs on Node 18 again: tool calls no longer fail with `AbortSignal.any is not a function`.
- **Copy** in About Logline copies the details Logline showed, built in the extension rather than sent back by the panel.
- In the narrowest side bar, the About dialog puts the version under the name instead of past the dialog's edge.
- Faster with many logs retained: removing a source or a run no longer rebuilds what Logline knows about every other source, and copying or sharing redacted logs, and finding the log statement behind each event, take less time. Moving the selection with **Up** and **Down** in the inspector no longer rebuilds every visible row, and resizing the panel narrows the rails and the inspector once a frame.
- The Logs panel runs edge to edge: the 20 pixels VS Code leaves at each side of a webview no longer frame the tabs, the Sources rail, and the table.
- **Clear logs** keeps any window that shares everything sharing, as the same share: an agent's share id stays valid and a wait for new logs goes on. A share of chosen runs still ends with a clear.
- A filter typed in the search box but not yet entered is no longer left out: **Run** and **Tail** on a connection apply it first, and choosing a whole term from the suggestions, such as `appname:"prod"`, applies it as Enter does. A highlighted suggestion no longer turns the search box white.
- What a connection's search found, such as `Fetched 1,000 of 57,253 logs`, wraps in a narrow panel instead of ending in an ellipsis. In a short or narrow panel, a connection's controls scroll within their bar, rather than pushing the table out of view and scrolling the whole panel, and the tip about rows waits for a taller panel.
- A JSON log without a message, such as a Datadog log whose service wrote it as JSON, shows its fields in the **Message** column (`job=recon batch.id=3`) instead of `JSON event`. A field such as `event` that holds an object no longer hides a `name` or `body` after it, nor does a `message` that is `null`.
- In editors without built-in SQLite, a query on a SQLite connection can no longer run a `sqlite3` command such as `.shell`: a line holding only `/` or `GO`, even with a comment after it, which `sqlite3` reads as the end of a statement, is refused, while such a line inside a quoted string or a comment runs as before. These editors need `sqlite3` 3.37 or later, which runs in its safe mode; an older one is refused with a message saying to update it.
- An agent's call to a VS Code window that never answers, such as one paused in a debugger, now gives up after 10 minutes with the error `TIMEOUT` and a message saying so, instead of waiting forever. A call the agent cancels ends at once with `CANCELLED`, and a production fetch an agent cancels or gives up on stops instead of running on.
- A batch of usage counts that does not reach PostHog is tried once more before it is dropped. Suggestions and votes are not: the form has already said they were not sent. A batch that fails while **Reset Usage ID** runs is dropped rather than sent under the new ID, and **Show Usage Data** lists events once PostHog accepts them, so one dropped after both tries is not listed.
- `telemetry.json` lists every value the `error` and `milestone` events can send.
- The first-run welcome shows once, as it says, even when it is left unanswered: switching to another panel tab, such as **Terminal**, and back no longer opens it again, and the panel points to the tour instead.

## 1.20.0 — 2026-11-05

### Fixes

- Redaction hides a whole object or array under a sensitive key in plain text, such as `{"credentials":{"user":"svc","key":"…"}}` or `secret=[a, b, c]`, rather than only its first member. One cut off before it closes is redacted to the end of the text, unless it is prose such as `Unexpected token: [ at line 3`.
- Redacted exports and agent responses keep integers above 2^53 and long decimals exact, instead of rounding IDs such as `9007199254740993`.
- Imported `.log` and `.txt` files get their levels the way a followed file does: `ERROR db down` is an error, a joined exception trace is an error, and a line with no level is **Unclassified** rather than **Info**.
- Imported files with Windows line endings join stack traces and Node.js crashes into one event, as files with Unix line endings do.
- A column for a field named like `constructor` or `toString` stays empty on events without that field, instead of showing internal code.
- Unchecking only **Unclassified** in the level menu is remembered after the panel reloads.
- Run times in the **Sources** rail follow `logline.timezone`, as the table does.
- A MongoDB URL whose password holds an unescaped `/` or `?` is refused rather than saved to settings with the password in it, and a password holding `@` moves out of a URL whole. A raw `@` after the host of a MongoDB URL now needs to be written `%40`, except in `appName`, where Azure Cosmos DB's URLs have one.
- A password pasted into a connection URL a second time leaves the URL field, as it does the first time.
- Changing the connection type while a test runs no longer lets that test's answer pass for a later test of the new type.
- Metric values no longer lose their size when shown: `99.96` shows as `100` rather than `1`, and `2e-10` keeps its exponent.
- Metric chart times and the run names in **Compare** drop their seconds and milliseconds in locales that write a comma before the milliseconds.
- A drag across a metric chart ends where the pointer is released, even past the chart's edge.
- **Copy filtered results** appears and goes as a source or run is chosen, rather than at the next filter change.
- Choosing a connection in the **Metrics** rail updates the query bar's example and **Watch** for it.
- Tab stays inside the tour's card, rather than moving to the dimmed panel behind it.
- A tooltip goes once its control has nothing more to say, such as a filter action that is available again.
- Turning on a connection's own query syntax after a filter failed to translate starts empty, rather than from the filter before it.
- A tool call whose id matches a built-in name, such as `constructor`, no longer shows `NaN s` in **AI calls**.
- Agents receive replies of several megabytes from the Logline window faster: a 16 MB reply took a fifteenth of the time in a local test.
- The first-run welcome shows again. Logline's own background settings made every new install look like an upgrade, so new users never saw the welcome, its tour, or its quick starts.
- Installing Logline with several windows open counts one install, not one for each window.

### Changes

- Installing Logline opens the Logs panel once, so the welcome is seen. It stays closed on remote hosts, such as a Codespace, where a synced extension installs afresh each time.
- If your editor does not update extensions automatically, an **Update** button appears at the top of the Logs panel when a new version is out. It installs the update, then becomes **Reload**. It checks at most once a day, or hourly while the store does not answer, and never with automatic updates on or update checks off. See [PRIVACY.md](PRIVACY.md#update-checks).
- Usage counts now include when the Logs panel opens, and opening it counts as activity. They also say which panel actions are used, how many events a search found, whether a terminal has the shell integration capture needs, which welcome option was chosen, how connecting an agent went, how the rating and feedback questions were answered, and more failures, by name and range only. See [PRIVACY.md](PRIVACY.md).

## 1.19.1 — 2026-11-02

### Fixes

- The **Add connection** form no longer scrolls the whole Logs panel when it opens in a short panel, which pushed the tabs out of view and left the form squeezed above an empty area.
- On a narrow panel, such as one in the side bar, opening the **Sources** rail, or the rail of **Compare**, **Traces**, or **Metrics**, lays it over the view rather than squeezing the search box and table into a sliver beside it.
- On the narrowest panels, the match count in the status bar is shortened so the pager's **Older page** arrow stays in reach, and a long tab name, such as the Connection form's, ends in an ellipsis rather than running past the panel's edge.

## 1.19.0 — 2026-11-01

### Changes

- **Google Cloud Logging**: search and tail the logs of a Google Cloud project, signed in with Application Default Credentials (`gcloud auth application-default login` or a service account key) or gcloud's own sign-in, so nothing is stored. The search box's filters become the Logging query language, shown before you press Run: `level:` is the severity, fields are read from the entry and its JSON payload, and words are searched as Cloud Logging searches them. **Logging query** sends a query as typed. See [Google Cloud Logging](docs/usage.md#google-cloud-logging).
- **Elasticsearch and OpenSearch**: search and tail an index pattern, data stream, or alias in Elasticsearch, Elastic Cloud, OpenSearch, or Amazon OpenSearch Service, signed in with a user and password, an API key, or AWS credentials. **Add Connection** lists the cluster's data streams and index patterns and suggests the fields that hold the time, level, and message, including the Elastic Common Schema's. The search box's filters become a query built by each field's type, shown before you press Run, and **Lucene** sends a query as typed. See [Elasticsearch and OpenSearch](docs/usage.md#elasticsearch-and-opensearch).
- **Grafana Loki**: search and tail a Loki, self-hosted or Grafana Cloud, from the Logs panel, signed in with a user and a password or token kept in secret storage, or a bearer token. The search box's filters become LogQL, shown before you press Run: words match lines without case, fields are read from JSON lines and stream labels, and `service:` chooses the streams read. Searches read newest first and count every match when the limit cuts them short, the Service list shows services by volume, and **LogQL** sends a query as typed. See [Grafana Loki](docs/usage.md#grafana-loki).
- **CloudWatch Logs**: search and tail up to 10 CloudWatch log groups from the Logs panel, read with an AWS profile as the AWS CLI reads it, including SSO sessions from `aws sso login`, so nothing is stored. The search box's filters become a CloudWatch filter pattern, shown before you press Run: fields compare the fields of JSON logs, words match the message, and `service:` chooses the log groups read. **Filter pattern** sends a pattern as typed. Searches use FilterLogEvents rather than Logs Insights, newest logs first, and agents you allow can fetch from a CloudWatch connection like any other. See [CloudWatch Logs](docs/usage.md#cloudwatch-logs).
- **Anonymous usage counts**: Logline sends counts of which features are used, how often, and how long they take, such as the kinds of capture started, views opened, connection types searched, and agent tools called, with every number in a range. It never sends log content, searches, file paths, names, or hosts. Usage counts follow VS Code's telemetry setting, `logline.telemetry.enabled` turns them off for Logline only, and **Logline: Show Usage Data** shows what was sent. See [Privacy](PRIVACY.md).
- **Suggest a feature** and **Vote on what's next**: tell the Logline developers what to build in a short form in the Logs panel, from **More actions** or the Command Palette. What you write is shown before it is sent, with credentials, email addresses, phone numbers, IP addresses, host names, URLs, and paths replaced; with usage counts off, it offers a GitHub issue instead.
- **Rate log doctor findings**: thumbs up and down on a finding in the **Issues** tab say whether that kind of finding helps you.
- **`logline.logServiceMaxRows`** (default 1,000) limits the logs one CloudWatch, Loki, Elasticsearch, or Cloud Logging search, or one tail read, fetches.

### Fixes

- **Ask Copilot** and **Fix with Copilot** work with the GitHub Copilot built into current VS Code, which no longer shows as an extension: Logline opened chat only when the Copilot Chat extension was installed, so it copied the prompt to the clipboard instead, Show Status said Copilot was not installed, and sharing offered no **Ask Copilot**.
- Suggesting a field's values as you type after `field:` is faster with large captures: the values are counted once and kept up to date as logs arrive and are dropped, rather than counted again from every retained log whenever new ones come in, and typing with nothing new stops at the 20 most frequent matches.
- A Datadog tail no longer shows logs again when a read goes back further than the one before it, such as every tenth read or after a late log.
- Pressing **Run** on a connection no longer stops a fetch an agent or a Log Explorer link started, and two searches sent at once no longer both run.
- **Run SQL…** reads SQLite names in brackets, such as `[a'b]`, and Postgres `E'…'` strings correctly when it checks that a query is one read-only statement, and refuses MySQL `SELECT … INTO OUTFILE` and `INTO DUMPFILE`, which write a file on the server.

## 1.18.0 — 2026-10-26

### Changes

- **Remove a run**: pointing at a finished run in the Sources rail shows **Remove** (the trash icon), which drops that run and its logs, such as a fetch you no longer need, and keeps the source and its other runs.
- A connection's result line names what a tail follows, such as *Tailing service:checkout · 1,024 logs*. Change the filter while tailing and **Tail** reads **Tail this filter**, which follows the new filter instead.
- Datadog searches use Datadog's own field names: `source:` is the log's source, a field without `@`, such as `env:prod`, matches a tag or an attribute, and one with `@`, such as `@http.url:`, only an attribute. Tags are also fields of fetched logs, so `env:prod` and `source:java` keep the logs Datadog returns.
- Datadog searches match as Datadog does: a field value matches the whole value unless it has a `*`, and a word of free text is a word of the message, which Datadog answers faster than a part of every attribute.
- **Wildcards**: a field value with `*`, such as `service:check*`, matches the whole value with `*` standing for any text, in every search, including SQL and MongoDB connections. A value without `*` still matches any part.
- **Service list** for Datadog: the services that logged in the range, by how many logs. Choosing one sets the `service:` term of the filter, so **Tail** follows that service.
- **Datadog syntax**: type a query in Datadog's own syntax, which **Run** and **Tail** send as typed; the search box then only narrows what is shown.
- **Remove** on **All runs** drops every finished run of a source at once.
- A Datadog tail of every log, with no filter, asks first.
- **`logline.datadogMaxRows`** (default 1,000) limits the logs one Datadog search, or one tail read, fetches; `logline.connectionMaxRows` now applies to databases only.
- A connection's result line says where a search's time went: how long the database or Datadog took to answer, how long Logline took to show the rows, and when the first rows appeared.
- Pressing **Run** while a connection search is running replaces it, instead of waiting for it to finish.

### Fixes

- Datadog is faster: a search reads up to 5,000 logs in one request instead of pages of 1,000, and counts the total at the same time instead of after.
- A Datadog tail reads as often as the organization's Datadog rate limit allows, from what Datadog reports with each answer, instead of every 15 seconds.
- Color codes in Datadog log messages are removed instead of shown as `[37;1m`.
- A Datadog tail reads back only as far as Datadog has been late to make logs searchable, at least 15 seconds, instead of a whole minute on every read, so a busy tail downloads far fewer logs it already showed.
- Fetched Datadog logs are turned into events faster.
- A Datadog search shows its newest 200 logs as soon as they arrive, while it reads the rest.

## 1.17.0 — 2026-10-25

### Changes

- **Add Connection is a form** in a **Connection** tab of the Logs panel, in place of a chain of quick picks; the tab shows while you add or edit a connection. Four steps open in turn: what you are connecting, a log service (Datadog) or a database to query (Postgres, MySQL, MongoDB, or SQLite), the connection details with **Test connection**, an optional log table and its columns, and a name. A database starts with no log table, to run the SQL or queries you type; choosing one also lets you search and tail it like logs. Postgres and MySQL take a URL or **Fields**, and a password in a pasted URL moves to the **Password** field; a failed test keeps what you typed, and the log table step shows each column's type, a sample value, and a preview of the first 5 rows with the mapped columns marked. The footer says what is left to do, and nothing is saved until **Add connection**. The tab's rail lists every connection, with **Edit** and **Remove** on each and **+** to add another; removing the connection being edited closes the form.
- **Edit connections**: **Edit** on a connection's row in the Sources rail, or **Logline: Edit Connection…**, opens the same form filled in, tests the connection, and selects its table and columns. Passwords and keys read *Saved · leave empty to keep*, and are kept only while the connection points at the same server or site; **Forget the saved password** drops one. **Save changes** replaces the connection in the settings it came from and keeps its id, so its runs stay with it.
- The Sources rail can be resized: drag its right edge, or focus it and press Left or Right; double-click resets it. The width is remembered and shared with the rail of Compare, Traces, and Metrics.
- The source of a connection that was removed, or is not in this workspace's settings, stays under **Connections** as *Not connected · fetched logs kept*, with **Remove**, instead of appearing under **Local**.
- Runs fetched from a connection or imported show their time and row count on a second line, so their names are not cut short.

### Fixes

- The Logs panel lines up: the line under the tabs meets the Sources rail and spans the table, the search row has the same space above and below it and starts in line with the table's first column, the Connections card is as wide as the rail's rows with its text in line with their labels, and the empty table's message starts where the Time column does.
- On Windows, Claude Code, Codex, and other MCP clients find the VS Code window of their project again. VS Code names folders with a lowercase drive letter (`c:\`) and agents start in `C:\`, so no window seemed to contain the agent's folder; folders now match whatever their case.
- When Logline cannot edit the MCP settings of Cursor, Windsurf, or Kiro and copies the server entry instead, the entry names the open folder (`--workspace ${workspaceFolder}`), as the one it writes does, so the editor's agent reads this window's logs.
- Redaction hides `passwd` values and the `Pwd` of connection strings, such as `Server=db;Uid=sa;Pwd=…`, from agents, exports, and copies.
- Stopping a run, or closing the window, no longer waits for a background process the run started in a process group of its own, such as a daemon or a `setsid` command, which kept its output open. The run ends a second after its own process exits, and shutdown saves the logs kept for disk.

## 1.16.0 — 2026-10-24

### Changes

- **A new icon**: the braces and dots, redrawn on a solid tile so they stand out on dark and light themes, also in the guide and the welcome.
- After a few days of use, Logline asks once whether you would rate it, and once more two weeks later if you choose **Not now**. **Don't ask again** stops it.

- **Connections**: search and tail the log table of a SQLite file or a Postgres server from the Logs panel. **Add Connection** connects, lists the tables, and suggests which columns hold the time, level, message, service, and trace id. Choosing the connection as the source shows a time range, **Run**, **Tail**, and **Run SQL…**; nothing is fetched until you press Run. The search box's filters become parameterized SQL, a line shows the SQL they run as and which terms Logline applies itself, such as regular expressions, and the result line says how many rows came back and how many matched. Each search is a run of its own, which the panel switches to, so search, Analyze, traces, export, and sharing with agents work on fetched rows and earlier results stay to compare. Queries are read-only and stopped after `logline.connectionTimeoutSeconds`, and passwords are kept in VS Code secret storage. See [Connections](docs/usage.md#connections).
- **Datadog**: search and tail the logs of a Datadog organization from the Logs panel, with an API and application key or an access token kept in secret storage. The search box's filters become Datadog search syntax, shown before you press Run, and terms Datadog cannot express are applied by Logline. **Open link…** fetches what a Log Explorer link points at, then every log of its trace. See [Datadog](docs/usage.md#datadog).
- **Metric queries**: the Metrics tab queries a connection's time series, a Datadog metric query or a database `SELECT` of time and value, and charts them with hover values and a legend. Drag across a spike to fetch the logs from that window, or to filter your local logs to it, and **Watch** a query to keep it in the Metrics list. See [Metrics from connections](docs/usage.md#metrics-from-connections).
- **Agents and production**: agents can fetch production logs from a connection you allow with **Allow agents**, with `logline_fetch_production` (a search or trace id over up to a day, at most 10 times a minute, into a run you can see), and compare them with your local runs with `logline_compare_with_production`. Connections are listed in `logline_list_shared_sources`. The new `logline-reproduce-prod` skill and MCP prompt reproduce a production failure locally and verify the fix. See [Agents and connections](docs/usage.md#agents-and-connections).
- **Compare**: a tab that lines up the errors of a production run (fetched from a connection, or an imported file) with the newest runs of a local source, matched by message across machines. Each error is marked **Reproduced**, **Fixed locally**, **Not seen locally**, **New**, or **Local only**, and new errors thrown from code you changed are marked with their line. Choosing an error shows an event from each side with the fields that differ. When a local run finishes, a notification says what it did, such as *1 production error fixed locally*. See [Compare production with local runs](docs/usage.md#compare-production-with-local-runs).
- **MySQL, Aurora, and MongoDB connections**: search and tail a MySQL or MariaDB table, including Aurora MySQL and RDS, and a MongoDB collection, including Atlas. Aurora and RDS connections to Postgres or MySQL can sign in with a short-lived AWS IAM token from a profile in `~/.aws`, including IAM Identity Center profiles after `aws sso login`, so no password is stored. MongoDB searches become `find` filters shown before you press Run, fields are read from a sample of documents, and **Run query…** takes a filter or a pipeline that only reads. See [MySQL](docs/usage.md#mysql-mariadb-and-aurora-mysql), [IAM sign-in](docs/usage.md#aurora-and-rds-sign-in-with-aws-iam), and [MongoDB](docs/usage.md#mongodb).

- **Sources rail**: the source and run picker is now a rail beside the logs, on Logs and Analyze. Local sources and connections are listed side by side, each with whether it is running or what it last did, such as *Tailing · 1,024 logs*, and the selected source shows its runs beneath it, named by when they started. Pointing at a source offers **Run**, **Stop**, and **Remove**; **Remove** drops its logs and runs, and Delete does the same for the focused source; a source Logline is running is stopped too, after asking. **+** adds a connection, **Stop all** sits in the rail's header while anything runs, and the rail collapses to a strip of icons, starting collapsed on narrow panels.
- **Share panel**: the arrow beside **Share with agent** opens what agents can read (everything, or specific runs), each agent with whether it is ready, connected, or reading, and **Connect…** for one that is not set up, and **Allow** for agents to fetch from each connection. While sharing, the button reads **Stop sharing**.
- **More actions** is down to eight items: copying, exporting, importing, and clearing logs, **Break on matching logs**, **Manage servers…**, **Settings**, and **Help**. Sharing options moved to the Share panel, **Add connection…** to the rail, and the OpenTelemetry receiver and status to the status bar.
- **Status bar**: the match count and compact page arrows on the left; on the right, **Capture**, **OpenTelemetry** (click to start or stop the receiver), **Sharing** (click for the Share panel), a memory meter whose panel shows what was received, kept, discarded, and cut short, and a check mark for **Status and troubleshooting**. It shows news, such as a finished import, instead of a constant status.
- **Analyze, Compare, Traces, and Metrics** follow the Logs layout. Analyze has tiles for logs, errors, p95 latency with its peak, and new error groups; volume stacked by level, where dragging across bars selects a window to show in Logs; latency on the same time axis beneath it; and error groups. Compare, Traces, and Metrics have a rail of their own that collapses with the Sources rail: errors by status and **From your changes**; services with their colors, **Only traces with errors**, and **Slower than 1 s**; and where metrics come from. Compare shows the selected error's two sides beside the table and tags errors from changed code, a trace's waterfall opens below the list so another can be chosen, and metric series are cards, one of which can be charted larger.
- **Welcome and tour**: a fresh install is welcomed once with **Take the 1-minute tour** or **Explore on my own**, and quick starts. The tour spotlights seven areas of the Logs panel with Back, Next, and Skip, and can be taken again from **More actions → Take the tour**, **Logline: Take the Tour**, or the guide. VS Code's Welcome page has a **Get started with Logline** walkthrough whose steps tick off as you go.
- **Logline Guide**: a sidebar with a search box and the guide's sections, and a **Get started** section whose three steps tick off as you capture a run, search it, and share it. Every card is written for the current panel, with new sections for connections and comparing with production; **Show me** points at the control in the Logs panel, opening its tab or menu first, and cards can run their command or open their setting. **What's new** leads with the newest release's highlights, then earlier releases in brief. Sections new in a release are marked **New** until you open them.
- **Settings** are grouped into Capture, Display, Memory and disk, Connections, Agents and privacy, OpenTelemetry, and Code insights, with the most-used first in each, instead of one alphabetical list. Descriptions link to related settings and commands, and describe the current panel and every connection type.

- Logs are parsed and kept about a third faster, so a large import finishes sooner: a million-line JSON file takes about 2 seconds instead of 2.7. Analyze, sorting while logs stream in, value autocomplete, and removing a source are also faster.

### Fixes

- The table no longer touches the search box once the row hint is dismissed: the toolbar, a connection's controls, and the hint each keep the same space below them.
- Column headers line up with their columns; an invisible drag handle had pushed each label to the right.
- In a narrow panel, times and levels stay whole: the message gives up width first, then extra columns are hidden, instead of times being cut to `20:5…`.
- The automatic columns show a nested field such as `http.status_code` once, rather than again by its short name.
- The search box and a connection's controls no longer show on the Compare tab, which has its own pickers.
- A menu or panel that opens above its button, such as near the bottom of a short panel, is no longer stretched to the top.

## 1.15.0 — 2026-10-16

### Changes

- **AI calls**: a tab that lists LLM calls, tool executions, and agent runs from OpenTelemetry spans that follow the GenAI semantic conventions. Totals show model calls, input and output tokens with the cached share, p50 and p95 latency, and tool calls, then each model's calls, tokens, p95, and errors. Choosing a call shows its conversation: system instructions, messages, the response, reasoning, and each tool call with the result of its `execute_tool` span, with **Previous** and **Next** through the rest of the conversation, **Trace**, and **Copy** as redacted Markdown. Responses cut short by a token limit stand out, and calls without recorded content still show their model, tokens, and timing. Older forms such as `gen_ai.system`, `gen_ai.usage.prompt_tokens`, OpenLLMetry's `gen_ai.prompt.<n>.*` attributes, and message span events are read too. Try it with [samples/genai-trace.json](samples/genai-trace.json).
- In the trace waterfall, GenAI spans carry a chip, marked with the AI calls icon, that opens the call in **AI calls**: a model call's chip shows its tokens, and an agent run's the model calls beneath it and their tokens.
- Agents get `logline_get_ai_calls`: totals per model and tool, the newest calls, and with `includeContent` the start of each call's messages and tool results, redacted. The `logline-triage` and `logline-slow-request` skills use it when an app calls an LLM.
- Prompts, responses, and tool payloads on spans and their GenAI message events keep up to 64 KiB per attribute when received, instead of being cut at 4 KiB, and stay out of span rows in the table and waterfall tooltips. Log records keep the usual 4 KiB.
- The toolbar is two rows instead of four, so a docked panel shows more logs. On narrow panels, tabs and filters show their icons and counts, and rows wrap instead of hiding controls off the edge.
- **More actions** reads like a VS Code menu: plain rows, with the one under the pointer or keyboard focus highlighted. Buttons are filled without an outline unless the color theme gives buttons a border, and summary tiles no longer have outlines.
- The [checkout sample](samples/checkout-demo) has a support assistant that drafts a reply to each declined order, so its agent runs, model calls, and tool call show in **AI calls** and in the trace of the failed checkout. It simulates the model and needs no API key.

### Behavior changes

The Logs panel is reorganized around tabs, so every view gets more room and new views no longer add toolbar buttons. Nothing was removed; some controls moved:

- **Analyze**, **Traces**, **Metrics**, and **Issues** (formerly **Log issues**) are tabs next to **Logs** instead of toolbar buttons and dialogs. **AI calls** and **Metrics** show while the OpenTelemetry receiver runs, so they can be found before data arrives, and once a service has sent data. Each view shows in place of the table, with its count on the tab, and the panel reopens on the tab it was left on. Choosing a bar in Analyze, **Filter logs by trace**, or **Show events** on an issue returns to **Logs** with the filter applied. Arrow keys move between tabs.
- **Terminal capture** is in the status bar at the bottom of the panel, as **Capture off** or **Capture on**, next to the OpenTelemetry receiver, sharing, the running command, and retention.
- **Clear logs** and **Copy filtered results** (formerly **Copy results**) are under **More actions**, with Export, Import, and the other occasional actions.
- **Saved searches** is an icon inside the search box, **Columns** an icon at the end of the filter row, and Run and Stop are icons beside the source picker.
- Paging, the mode, and the retention counts share one status bar line; hover the counts for every figure.

### Fixes

- Redaction no longer hides token counts such as `max_tokens`, `prompt_tokens`, and `gen_ai.usage.input_tokens` in logs, span attributes, agent results, and exports, and no longer turns a missing sensitive field into `[REDACTED]`.
- The **Sources** and **Runs** switcher in the source picker shows as tabs again, and the Left and Right arrow keys switch between them.

## 1.14.1 — 2026-10-10

### Performance

- Log lenses, log doctor, and agent inspection find the statement that logged an event about 30 times faster in code where many statements share their words and differ only in numbers or short words, such as `retry ${n} of 5 failed`: 1,000 events among 4,000 such statements took 386 ms and now take 12 ms.

### Fixes

- **Logline: Connect Claude Code or Codex** quotes paths in the PowerShell setup command with single quotes, so a path with `$` or a backtick is no longer expanded, and quotes in Command Prompt are escaped the way programs read them.
- The log doctor health report keeps a source name or finding that contains `|`, `\`, or a line break inside its table cell.

## 1.14.0 — 2026-10-10

### Changes

- **Connect Claude Code or Codex** also installs three skills, step-by-step investigations with the Logline tools: `logline-verify` checks a change in the logs it produces, `logline-triage` ranks what is failing and why, and `logline-slow-request` explains where a slow request spends its time. The agent picks one when a request fits, or start one with `/logline-verify` in Claude Code or `$logline-verify` in Codex. Installed skills update with Logline. The MCP server offers the same workflows as prompts to any client that supports them.
- **Metrics**: the OpenTelemetry receiver keeps metrics instead of discarding them. **Metrics** in the toolbar lists each series with its latest value and a trend line: gauges by value, counters as a rate per second, and histograms by the p95 of the latest interval. Apps Logline points at the receiver export metrics every 5 seconds.
- Log doctor checks OpenTelemetry spans and metrics against the semantic conventions: services without a name, ids in span names, 5xx responses not marked as errors, HTTP server spans without `http.route`, attribute names replaced in the stable conventions, and units in metric names. Findings are listed per service under **OpenTelemetry conventions** in **Log issues** and the health report, with **Show trace**.
- **Logline: Show Status** (also **More actions → Status and troubleshooting…**) shows the OpenTelemetry receiver, agent connections and skills, sharing, capture, retention, and editor features in one list. Each item that is off or broken offers its fix, such as choosing another receiver port when 4318 was taken, and **Copy status** copies it for a bug report.
- In Cursor, Windsurf, and Kiro, **Connect Claude Code or Codex** offers the editor's own agent first and adds Logline to its MCP settings file. Without GitHub Copilot Chat, **Fix with Copilot** and the **Ask Copilot** button are not offered, and investigation prompts are copied for another agent.
- **My changes**, next to the level filter in a git repository, shows only logs from code you changed since the last commit: the statement that logged them, the location they report, or a frame in their stack trace is on a changed line, and new files count throughout. It adds `changed:true` to every `OR` branch, so it combines with any search (`level:error changed:true` for errors your edits caused) and works in Analyze, exports, saved searches, and **Break on matching logs**. Edits count once saved or written to disk, including by an agent or formatter. Agent searches, analysis, and waits take `changedOnly` for the same filter, and say how many files changed.
- The trace waterfall shows each span's **self time**: its duration less the time its child spans cover, counting parallel children once. **Where the time went** above the waterfall ranks the operations that spent the most time themselves, per service, with how many spans each had and their share of the trace; choose one to jump to its first span. A slow request whose time is in its own code, rather than in a database call or downstream service, now stands out without reading the whole waterfall. `logline_get_trace` returns the same self times and ranking to agents.
- Log lenses show how long a statement's work takes when its events report a duration (`durationMs`, `duration`, `duration_ms`, or `responseTime`): **1,204 hits · p50 12 ms · p95 180 ms**, from its latest 256 retained events. Hover for p99 and the maximum.
- An uncaught Node.js crash becomes one event: the `path:line` header, source line, caret, error, `at` frames, error properties, and the `Node.js v…` line are joined, and the row shows the error (`TypeError: …`) instead of the path.
- Joined plain-text traces headed by an exception, and Node crash blocks, are errors instead of Unclassified when the line has no leading severity.
- Frames of joined traces such as `TypeError: …` are clickable in the expanded event and anchor error grouping.
- A plain-text crash or stack trace that follows a JSON error from the same source and run, within 2 seconds (30 seconds for a Node crash that ends the process), is linked to it. The error's details show the crash's stack, and the crash row leads back to the error. Both stay separate events in capture order, and agent `inspect` of the error includes the crash, redacted on its own.
- The Logs toolbar is quieter: the search row's controls have no border until hovered, opened, or on, the filter box gets more room, **My changes** looks like an applied filter while on, only **Live** keeps a colored outline, and **Log issues** shows its count in the warning color. On narrow panels, **Saved searches**, **Columns**, **Copy results**, **Traces**, **Metrics**, and **Log issues** show only their icon and count, so an applied filter keeps the search box usable.

### Security

- Logs shared with agents, and redacted exports, now also hide credentials that appear without a sensitive key name: GitHub, AWS, Slack, Google and Stripe keys, JSON Web Tokens, bearer tokens, private keys, and passwords in URLs such as `postgres://user:password@host`.
- An MCP agent started outside a window's workspace folders can no longer read that window's shared logs because it happens to be the only one open. Set `LOGLINE_WORKSPACE` to choose a window explicitly.
- `.logline/latest.log`, which is unredacted, is readable only by your user. Folders and files written by earlier versions are tightened on the next write.

### Fixes

- Copilot and an MCP agent such as Claude Code can both wait for new logs at once (up to four waits) instead of the second failing as busy, and waiting searches again only when new events arrive.
- Turning `logline.externalAgents` off and on quickly no longer leaves an extra agent listener running.
- The OpenTelemetry receiver no longer decompresses a request body it already refused as too large.

## 1.13.1 — 2026-10-04

### Changes

- Improved Marketplace listing: categories, keywords, sponsor link, and README overview.

## 1.13.0 — 2026-10-04

### Changes

- **Analyze** opens with totals for events, errors, and p50/p95/p99 latency, adds the most common values of fields such as source, service, and path, and shows status codes as bars. Every bar, status code, value, pattern, and error group filters the logs to it. Patterns read like `POST * completed in *`, show their share, trend, and a **New** badge, and there are 20 instead of 10. Error groups show where they were thrown, when they were first and last seen, and their trend.
- **Log doctor** reports failures logged at info or debug (with a **Raise to error** quick fix), errors without a trace or request id when most logs have one, and statements whose events average 8 KB or more or were truncated. It also finds secrets and personal data in output that no statement accounts for, such as libraries, imports, and terminals, and lists them by source with **Show example**. The health report explains what to do about each kind of finding.
- The newest logs appear at the top of the Logs panel, as in Datadog and other log tools. Scrolling down to read leaves Live so new rows no longer push the rows you are reading, and scrolling back to the top resumes it. Set `logline.newestFirst` to `false` for terminal order.

### Performance

- Live refreshes send only the new rows instead of the whole 1,000-row page, so a busy stream sends about 25 KiB per refresh instead of about 400 KiB.
- Scrolling builds only the rows that come into view and leaves the others in place: frames take about a third of the time, and the slowest frame went from about 10 ms to under 3 ms.
- Refreshes no longer force a layout per table cell for keyboard navigation, or a layout of the half-updated toolbar before rendering rows.

### Fixes

- **Analyze** no longer splits one message into many patterns or error groups when it contains numbers with units (`after 48ms`), or one error into two groups when it was logged both with and without its stack.
- A few events with timestamps far from the rest, such as plain lines stamped on arrival among replayed logs, no longer squeeze the **Analyze** charts into a few bars; they are noted and left out of the time charts only.
- Following a large log file could read the whole file instead of its tail when the extension host was busy at start-up.
- A task that cannot start keeps its spawn error as the reason instead of `exit code -2`.

## 1.12.2 — 2026-10-04

### Fixes

- The Traces list names a trace that has only logs by the request its logs describe, such as `POST /orders/checkout`, instead of its first log message. Logline reads the method and path from fields like `method`, `path`, `requestUrl`, or `http.route`, or from `requestUrl=…` and `GET /path` text in a message, and leaves out the query string.
- Long operations in the Traces list wrap to two lines instead of being cut off; the tooltip still has all of it.
- Searches and columns treat `http.method` and `requestMethod` as `method`, and `http.route`, `http.target`, `http.url`, `requestUrl`, `requestUri`, and `uri` as `path`.

## 1.12.1 — 2026-10-04

### Fixes

- **Logline: Connect Claude Code or Codex** writes the setup command for your default terminal shell. On Windows with Git Bash it no longer starts with PowerShell's `&`, which failed with `syntax error near unexpected token '&'`; Command Prompt gets plain double quotes, and PowerShell is unchanged.

## 1.12.0 — 2026-10-04

### Behavior changes

- Each VS Code window running Logline now listens on `127.0.0.1` for MCP clients and keeps a small discovery file in `~/.logline/agents/`, readable only by you, plus the MCP server script at `~/.logline/mcp.js`. Agents still read nothing until you choose **Share with agent**. Set `logline.externalAgents` to `false` to turn this off.
- The status line shows sharing as **Sharing all runs** or **Sharing N runs**, with details in its tooltip, and the running command as a single muted line.
- Messages in the table no longer have a tooltip.
- While **Live**, new rows are held only while the pointer moves over the table. Two seconds after it stops, or as soon as it leaves, the table catches up, so a pointer resting on the table no longer freezes it.

### Changes

- Share logs with **Claude Code**, **Codex**, and other MCP clients, not only Copilot. **Logline: Connect Claude Code or Codex** (also under **More actions**) registers Logline's MCP server with the agent; it exposes the same six read-only tools, answers only from what **Share with agent** shares, always redacted, and **Sharing · Stop** cuts every agent off. The server runs with VS Code's own runtime from `~/.logline/mcp.js` and reaches the window whose workspace contains the agent's working directory over `127.0.0.1` with a per-window token. While sharing, the status line shows which agents read the logs recently. Set `logline.externalAgents` to `false` to turn this off.
- While sharing, the status line names the agents that read the logs under the current grant, such as *Sharing all runs · read by Claude Code*. Stopping sharing clears it, and an agent's refused calls do not count.
- The status line stays on one line: shorter sharing text with details in its tooltip, and the running command as a muted `$ …` line cut to fit.
- The Traces list gives the operation the remaining width, with the full operation and trace id in its tooltip, and its duration column lines up with each row.
- Messages in the table no longer show a tooltip that repeats them; click a row to read the full message. Tooltips wrap long values and stop at 280 characters.
- The run picker names runs by their command, or their task or source, instead of an internal id. Observed VS Code tasks record their command line.

## 1.11.0 — 2026-10-03

### Behavior changes

Nothing was removed, but a few things look or behave differently after updating:

- While **Live**, new rows are held while the pointer is over the table and appear when it leaves, so rows no longer move under the pointer. The mode label says when rows are held.
- Actions on expanded events have new names: **Show context** is **Surrounding logs**, **Open log statement** is **Open code**, **Break when this logs again** is **Break here**, **Show trace** is **Trace**, **Copy event** is **Copy**, and **Share source with Agent** is **Share with agent**. The toolbar's **Share logs with agent** is **Share with agent**.
- Log lens counts drop evicted events right away instead of within about 10 seconds.
- Log doctor findings also appear in the Logs panel (**Log issues**, row icons, and expanded events), not only in the Problems panel. Set `logline.logDoctor` to `off` to turn them off.

### Changes

- Expanded events show their actions as one labeled toolbar with icons: **Surrounding logs**, **Trace**, **Open code**, and **Break here** on the left, **Copy** and **Share with agent** on the right. Actions that do not apply to an event, such as **Trace** without a trace id, stay visible but disabled, with the reason in their tooltip, so they can be discovered from any event. **Open code** shows the file name and line, with the full path in its tooltip. A dismissible tip under the event explains right-click filtering on table cells.
- Rows show what they link to without being opened: a code icon when Logline knows the log statement behind the event, the trace icon, and a log doctor icon when that statement has a finding. Hovering a row reveals icon buttons at the end of its message for **Surrounding logs**, **Trace**, **Open code**, and **Break here**, a chevron marks rows that expand, and a one-time tip explains opening events.
- Toolbar buttons have icons (terminal capture, share with agent, Live/Resume/Browse, clear, stop, levels, saved searches, columns, analyze, copy results) and descriptive tooltips. Tooltips appear after a short pause instead of the browser's one-second delay, on hover or keyboard focus, styled like editor hovers. On narrower panels, **Clear**, **Stop all**, **Copy results**, **Saved searches**, and **Columns** show only their icon, leaving room for the search box. **Share logs with agent** is now **Share with agent** (**Sharing · Stop** while on), and the remove button on search filter chips is centered.
- While following live, new rows are held while the pointer is over the table, so rows do not move between pointing and clicking; the mode label says so, and the rows catch up when the pointer leaves.
- Add **Log issues** to the Logs toolbar while log doctor is on, with a count when it has findings and an explanation of what it checks when it has none. It lists findings by kind (secrets, personal data, missing exceptions, noisy statements, values in messages) with **Fix…**, which opens the statement with its quick fixes, **Show events**, and a link to the full report. An expanded event explains the findings on its statement with the same actions.
- The Traces list no longer offers **Start OpenTelemetry receiver** while the receiver is already running. Its empty state says where the receiver is listening and how to point an app at it.
- Log lenses no longer slow down the editor in large workspaces. Each statement is matched by its rarest word instead of its longest, so statements that share common words ("Processing", "completed") are no longer all tested against every message, and once retention is full, evicted events are subtracted instead of recounting every retained event every 10 seconds.
- Log doctor reuses source it already read, skips refreshes when no counts changed, and only updates Problems for files whose findings changed.

## 1.10.0 — 2026-10-03

### Behavior changes

Nothing was removed or renamed, but some new features are on by default and change what you see after updating. Each can be turned off with one setting:

- Plain-text stack traces are joined into one event instead of one event per line. Set `logline.joinStackTraces` to `false` to keep one event per line.
- Docker Compose and `kubectl logs --prefix` output is split into one source per service. A saved search scoped to the source that captured that output no longer matches its events; scope it to a service source instead, or set `logline.containerPrefixes` to `off`.
- Output from debug sessions (F5) appears in Logs. Set `logline.captureDebugSessions` to `false` to turn this off.
- Logging calls in your editor show a CodeLens with live hit counts. Set `logline.logLenses` to `off` to hide them.
- Log doctor reports problems with log statements in the Problems panel. Set `logline.logDoctor` to `security` to report only secrets and personal data, or `off` to turn it off.

### Changes

- Split **Docker Compose** (`api-1  | …`) and `kubectl logs --prefix` (`[pod/…/…] …`) output by its container prefix, so JSON and logfmt payloads keep their level and fields and each service becomes its own source. Stack traces are joined per container, Docker timestamps are used when the payload has none, and the container name is kept as a searchable `container` field. Works for commands, captured terminals, followed files, and imports. **Logline: Follow Docker Compose Project** tails a compose file in the workspace. Controlled by `logline.containerPrefixes`.
- Add **log breakpoints**. **Break when this logs again** on an expanded event puts a debugger breakpoint on the statement that logged it. **More actions → Break on matching logs** does the same for every statement that logged a match of the current filter, and pauses a debug session right after it logs another match that Logline cannot map to code. **Logline: Manage Log Breakpoints** and a status bar item list and remove them.
- Add **log doctor**: the Problems panel reports log statements that logged secrets (tokens, keys, credential fields) or personal data (email addresses, card numbers), errors logged in a catch block without the caught exception, statements that produce most of the log volume, and values formatted into message text. Evidence is masked. Quick fixes lower a level, pass the exception, add a `logline-ignore` comment, or hand the statement to Copilot, and **Logline: Show Log Health** writes a Markdown summary. Controlled by `logline.logDoctor`.
- Add a **Traces** list to the Logs toolbar with recent requests from spans and from logs with a trace id, their services, duration, and errors; choosing one opens its waterfall, which can return to the list. Rows that belong to a trace get a trace button, and a chip shows where the OpenTelemetry receiver listens.
- Add a [Docker Compose sample](samples/compose-demo.log) and a small [checkout demo app](samples/README.md) that sends logs and traces, and refresh the demo.
- Remove the roadmap documents; the features they proposed are implemented.
- Capture Debug Console output from **debug sessions** (F5) for every debugger; configurations that print to the integrated terminal are covered by terminal capture. Each launch configuration is a source and each session a run that can be stopped from the Runs tab. Code locations reported by the debugger link events to their log statement. Controlled by `logline.captureDebugSessions`.
- Add a local **OpenTelemetry receiver** (OTLP/HTTP, JSON and protobuf, gzip/deflate) on `127.0.0.1:4318`, started from **More actions** or **Logline: Start OpenTelemetry Receiver**. Log records become events from an **OTel ·** source per service, and trace roots and incoming requests appear as rows with their duration. While it runs, Logline servers and tasks, debug sessions, and new terminals get standard `OTEL_*` variables unless you already configured an exporter. Start and Stop apply to the current window; `logline.otlp.enabled` starts it automatically.
- Add **Show trace** for events with a trace id: a waterfall of spans across services with errors, the critical path, and the trace's logs, including plain JSON logs that carry the same trace id. The new `logline_get_trace` Copilot tool returns the same view for shared sources, redacted.
- Add **live log lenses**: logging calls in workspace source files show a CodeLens with hits, errors, and recency, plus a hover with recent messages, and can be marked in the gutter when they logged errors. Click the CodeLens to filter Logs. Expanded events offer **Open log statement**, and **Logline: Show Log Statements That Have Not Logged** lists statements in the active file that have not logged. Controlled by `logline.logLenses`. Messages can be concatenated, wrapped in format calls, or follow a context argument, and files that events report are indexed on demand beyond `logline.logLensMaxFiles`.
- Add **Logline: Follow Log File** to tail local files like `tail -F`: shows the end of existing content, then new lines, and keeps following through truncation, in-place rewrites, rotation, and files created later. Each file is its own source with an inline **Stop** action.
- Parse plain-text logfmt lines (`level=warn msg="slow query" durationMs=212`) into structured events with level, message, timestamp, and searchable fields.
- Join plain-text Java, Node, and Python stack traces into one event, so exception details, source links, and error grouping work for text logs. Controlled by `logline.joinStackTraces`.
- Speed up sorted views while logs stream, sorting in general, and repeated value autocomplete.
- Keep log lenses responsive: attributing a message to a log statement no longer backtracks (a crafted 512-character message took close to a minute), indexing minified single-line files is linear, and open editors larger than 512 KB are skipped like files on disk.
- The OpenTelemetry receiver no longer fails a request over a timestamp outside the range a date can hold, and a crashed decoder worker only fails its own requests. Debug launches keep an exporter configured in their `envFile` (or a Python workspace `.env`) instead of overriding it.
- Copilot trace results redact source labels and span event names, and sharing selected OpenTelemetry runs shares only those runs' spans. Debug output lines split across output events keep the location where they started.
- `logline.persistLogs` writes a `.gitignore` into `.logline/` so persisted, unredacted logs are not committed by accident.
- The Logs status line no longer shows an empty box after the session count when no command is running.

## 1.9.1 — 2026-09-17

- Refresh the demo with a short walkthrough of live capture, source and run scoping, stopping an active run, filtering, and event inspection.

## 1.9.0 — 2026-09-17

- Register already-open terminals for future capture, clean up empty completed terminal metadata as retained events disappear, and clarify that commands already in progress cannot be backfilled.
- Replace the command-run selector with an accessible dropdown that provides one-click stopping for individual Logline-owned processes and VS Code tasks. Externally captured terminal commands remain visible but observe-only.
- Combine source and run filtering into one accessible dropdown with Sources and Runs tabs.
- Clarify the terminal capture toggle with explicit On, Off, Capturing…, and Needs attention labels.

## 1.8.0 — 2026-09-15

- Capture new commands from supported VS Code shell-integrated terminals after enabling **Capture**, with incremental ANSI normalization, progress-line handling, conservative plain-text severity detection, source/run filtering, and an **Unclassified** level.
- Add **Share logs with agent** with a first-time confirmation, sharing of retained sources and new runs, a visible **Sharing logs · Stop** control, optional specific-run selection in More actions, and exact-run sharing from an expanded event. Five read-only Copilot tools support source listing, bounded search, event inspection, analysis, and waiting for fresh logs. Results respect the sharing scope and are always redacted; sharing is in-memory and revocable.
- Add an editable **Ask Copilot** investigation handoff and keep Markdown export as a fallback when Copilot chat is unavailable.

## 1.7.1 — 2026-09-15

- Refresh the README with a quick start, current feature map, search examples, configuration guidance, and a demo GIF.
- Add a detailed usage reference for import/export behavior, tasks, formats, and retention.

## 1.7.0 — 2026-09-14

- Add a visual Logline Guide with a responsive Quick reference tab, accessible tabs, keyboard navigation, and curated What’s New release cards.
- Add compact visual previews for capture, search, inspection, analysis, sharing, and retention while keeping the existing feature cards and links.
- Make applied filters editable as removable chips and add keyboard-friendly cell Include/Exclude actions that preserve OR branches and active scope.
- Keep table focus, Live/Browse state, inspection, columns, and analysis context stable while snapshots and layout updates arrive.
- Keep guide links keyboard-friendly, focus release destinations, acknowledge updates only after What’s New is shown, and preserve offline operation.
- Align guide copy with the actual command palette and saved-search controls, including the full task-conversion command and delete action.

## 1.6.0 — 2026-09-14

- Keep the server selector width stable as session status labels change; keep toolbar and search actions on one row and allow narrow panels to scroll horizontally.
- Stream full exports with cancellable progress and staged local writes; cap CSV at 200 payload columns and whole-file provider exports at 16 MiB.
- Normalize configuration ranges and types before capture, require integer count/timer settings, and validate saved server entries before auto-start.
- Apply explicit filters, paging, sorting, and column selection while inspecting an event by returning to Browse; continue ignoring live row updates while inspection stays open.
- Preserve the query prefix in autocomplete, escape suggested values, ignore stale input/server responses, and use server indexes for value suggestions.
- Generate scoped task identities and resolve dependencies against the latest run in the same workspace folder, including converted labels.
- Target the selected server when names are duplicated, validate persisted saved searches, and reuse default text-redaction patterns.

- Limit Copy results and AI exports before cloning/redaction by reusing indexed paging; read export settings once per selection.
- Include flattened fields and dependency strings in estimated retention memory. Wide events may now be evicted sooner under the same budget.
- Preserve regex case, uppercase escapes, and flags; support numeric `id` and `timestampMs` queries.
- Handle non-primitive log metadata without interrupting ingestion and preserve payload fields named like JavaScript prototype properties.
- Replace deeply nested JSON with the redaction marker if structured redaction cannot complete, preventing a fallback to unredacted JSON text.
- Count and report failed persistence batches while allowing later writes to continue.
- Save level-only searches and distinguish otherwise identical searches with different level filters.
- Discover tasks across workspace folders, preserve their scope, and retain literal argument mode for an explicit empty argument array.
- Refuse task conversion into malformed or concurrently changed files; preserve multiple trailing JSONC comments during insertion.
- Allow structured columns after plain startup output and include fields from all case variants of a selected server ID.
- Correct import/export, saved-search, memory, and process-control documentation; add a reproducible benchmark and prioritized code review.

## 1.5.0 — 2026-09-09

- Fix Live following after layout changes and resume, avoid losing updates while a snapshot is in flight, and switch sorting to Browse until Live is explicitly resumed.
- Preserve expanded details and their scroll position across virtual-table updates; restore focus without scrolling and keep preview rows at a consistent height.
- Offer custom retained payload fields in Columns, scope automatic choices to the selected server, and recognize ECS, Pino HTTP, and individual OpenTelemetry log-record fields.

- Drain excluded stdout/stderr pipes so single-stream capture cannot block the server.
- Reuse string collators and cache sorted pages while their data and filters remain unchanged.
- Compute timestamp bounds without spreading the retained set into function arguments, fixing Analyze and patterns with large retention settings.
- Release field-name indexes and cached event references on eviction; bound the disk-write queue to 8 MiB and report skipped writes when the disk falls behind.
- Stream local JSON, JSONL, CSV and plain-text imports, yield between batches, preserve raw JSON without a parse/serialize/parse cycle, and truncate oversized records at the configured line-length limit.
- Count extracted fields directly and apply the 120-field limit to nested aliases and MDC fields together.

## 1.4.0 — 2026-09-08

**Performance**

- Re-running a filter no longer rescans the whole retained set. Because events only ever arrive at one end of the ring and are evicted from the other, a repeated query now tests just the events that arrived since the last refresh — a filtered view of 100k events costs ~0.2 ms per refresh instead of ~23 ms, so live tailing with a search active no longer stalls the extension host twice a second.
- Match free-text terms with a case-insensitive regex per field instead of lower-casing a joined copy of level, message, and raw for every event, cutting a cold search over 100k events from ~23 ms to ~7 ms.
- Send only the field columns a row actually displays to the webview, halving the per-refresh payload (665 KiB → 353 KiB on wide structured logs).
- Stop cloning every matching event (and its field map) for facets and analysis, which only ever read them.
- Skip parsing structured events that carry no exception-shaped key when grouping errors, and skip the normalization passes that cannot match a given message. Analysis of 100k events drops from ~167 ms to ~123 ms and facets from ~16 ms to ~3.5 ms.
- Answer field-name autocomplete from the indexes maintained during ingest rather than scanning retained events on each keystroke (~6.6 ms → ~0.02 ms), and keep suggestions scoped to the selected server.

**Import**

- Import CSV files alongside JSON, JSONL, and plain text. A Logline CSV export round-trips exactly through its `raw` column, and a CSV from anywhere else becomes an event built from its own headers.

**Quality**

- Add regression coverage for the incremental match cache (counts and pages stay identical to a cold scan across ingestion, eviction, filter switches, and paging), relative-time queries bypassing that cache, per-server field suggestions, the exception pre-test, and CSV import parsing.

## 1.3.0 — 2026-09-08

**Task integration**

- Capture VS Code shell, process, `node-terminal`, and `launch.json` pre-launch task lifecycle events, dependency metadata, process ids, and exit reasons.
- Convert existing executable tasks into Logline `CustomExecution` tasks, including supported `dependsOn` chains and VS Code variable resolution.
- Add task-level `shell`, `jsonOnly`, and stable task metadata options.

**Search and analysis**

- Add saved searches, field/value autocomplete, and value facets.
- Sort retained events by any captured field.
- Rearrange and resize table columns with persisted drag-and-drop layout state.
- Sort directly from table headers; remove the separate sort controls.
- Show drag grips and remove controls for payload columns, with a Fields menu to restore hidden fields.
- Give search its own row with separate saved-search, value-filter, column, and analysis controls.
- Initialize sorting and resizing for plain logs, apply widths to the actual table columns, and keep widths attached to fields when reordered. Separate sort buttons from drag grips and resize handles; sort Source by its displayed stream.
- Add normalized error grouping and rate/error/latency/status-code charts.
- Cluster all retained events (any level) into the top 10 log patterns by volume with a trend, flag statistically anomalous rate/error/latency buckets, and group errors by exception type and originating stack frame instead of raw message text.
- Redact camelCase secret assignments in free-text messages and keep context from crossing events with unknown session boundaries.

**Interface**

- Restyle the search row's filter and tool buttons (levels, saved searches, filter-by-value, columns, analyze) as quiet, borderless controls that pick up a background only on hover or when open, so they read as one light strip instead of a wall of boxes next to the primary Run/Live actions; group them with subtle dividers instead.
- Hide table-header drag grips, sort arrows, and column-remove controls until the header is hovered or focused, cutting the per-column icon clutter.
- Fix a popover (e.g. Columns) growing past the bottom of a short, docked panel and forcing the whole page to scroll horizontally — panels now flip above their trigger and cap their own height when there isn't room below.
- Fix saved-search and filter-by-value list items rendering in the button-foreground color instead of the theme's normal text color.
- Let non-message columns shrink (down to the same floor manual resizing enforces) when the table doesn't fit, instead of only the Message column ever reacting to added or removed columns while the rest forced a horizontal scrollbar.

**Quality**

- Add test coverage for the task-to-Logline JSONC writer (`appendTasksToJsonc`), saved-search dedup/eviction, the new task/query fields, per-session and time-range log retrieval, field/value autocomplete, and the facets and autocomplete rendering in the webview.

## 1.2.0 — 2026-09-07

**Debugging**

- Show structured exception stacks with readable line breaks, nested causes, and workspace source links, while keeping the original event available.
- Add a surrounding-context view with up to 25 events before and after an event across levels and captured streams in the same server session, preserving the search view.
- Keep context from crossing imported-file boundaries and account for expanded details when virtualizing rows.
- Parse array-shaped stack trace fields (used by some structured loggers), not just newline-joined strings.

**Sessions and sharing**

- Track session lifecycle and active counts per server in the Logs selector.
- Export the current server, search, and level filters as redacted JSON Lines, JSON, or CSV.
- Combine standard and AI exports under one Export button with a format picker.
- Import JSON/JSONL logs for offline searching and create bounded redacted Markdown context for AI tools.
- Add configurable export redaction fields and replacement text.
- Fix CSV export silently losing a log field's value when its name collided with a reserved column (e.g. a custom `sessionId` field); field columns are now unambiguously prefixed.

## 1.1.0 — 2026-09-06

**Performance**

- Selecting a server no longer falls back to a full scan of retained events — a per-server index keeps it as fast as the unfiltered view even at 100k+ events.
- The Logs panel now updates when data actually changes, pushed from the extension and coalesced, instead of polling on a fixed interval.
- The table only renders the rows scrolled into view (virtualized), so a refresh no longer rebuilds all 1,000 DOM rows on a page.
- Query regexes compile once per search instead of once per event; timestamp formatting is cached; row clicks use one delegated listener instead of one per row.
- Plain-text log lines skip the `JSON.parse` attempt entirely instead of relying on a failed parse.
- Persisting logs to disk no longer blocks the extension host — writes happen off the main thread and are serialized so nothing is dropped.
- Lowered default retention (`maxEvents` 100,000 → 50,000) and refresh coalescing window (`refreshIntervalMs` 250ms → 500ms) to reduce memory and CPU headroom by default; both remain configurable.

**Compatibility**

- Reads Log4j2 JsonLayout's `timeMillis` as the event timestamp, and flattens MDC values nested under `contextMap` into searchable fields.
- New per-server `jsonOnly` option discards non-JSON lines, for commands (like `gradle bootRun`) that interleave build-tool output with the application's structured logs.
- Stopping a server on Windows now terminates its whole process tree (`taskkill /T`), rather than only the immediate process — Gradle/Java child processes and the ports they hold no longer linger.
- Task arguments (`args` in a `.vscode/tasks.json` entry) are passed to the process as literal argv, not joined into a shell string, so an argument containing spaces or quotes no longer breaks.
- `.vscode/tasks.json` is now read as JSONC — comments and trailing commas no longer make Logline's task discovery silently fail.
- Fixed a Logline task never signaling completion to VS Code's task system, so it showed "Executing task" indefinitely even after the process had exited.

**UI**

- The level filter is now a multi-select (any combination of levels, not just "at least X"), with a summary label like "Error only" or "3 levels".
- A search-syntax reference (ⓘ next to the search box) documents field filters, aliases, wildcards, numeric ranges, regex, and time-range queries.
- Fixed the toolbar and table layout squishing and wrapping oddly in a narrow panel.

**Internal**

- Migrated the extension host and its supporting modules to TypeScript (`src/`, compiled to `out/`). The webview's `viewer.js` remains plain JS.

## 1.0.0 — 2026-09-06

First release.

- Live tail for long-running server processes, in a bottom-panel **Logs** tab beside Terminal.
- Streams stdout and stderr from saved servers or from VS Code tasks of type `logline`. Several servers can run at once, and the dropdown filters the view by server.
- Parses JSON log lines into columns, auto-detecting common fields such as `service`, `method`, `path`, `status` and `durationMs`, while preserving plain-text output like framework startup banners.
- Datadog-style search: field filters, quoted phrases, negation and OR, wildcards, numeric comparisons and ranges, field presence, regex, and relative or absolute time ranges. Field names match as typed and fall back to common aliases.
- Level filters, expandable per-event detail with **Copy event**, and timestamps in local time or UTC.
- Bounded retention by event count and estimated memory, with live counters in the footer. `maxEvents` and `maxMemoryMb` apply immediately, without reloading the window.
- Optional persistence to `.logline/latest.log`, rolling over to `latest.log.1` at the configured size.
- Running server commands requires a trusted workspace; the extension is disabled in restricted mode and in virtual workspaces.
