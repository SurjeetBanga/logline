# Logline

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version/surjeetbanga.logline.svg?label=VS%20Code%20Marketplace&color=4f46e5)](https://marketplace.visualstudio.com/items?itemName=surjeetbanga.logline)
[![Installs](https://vsmarketplacebadges.dev/installs-short/surjeetbanga.logline.svg?color=4f46e5)](https://marketplace.visualstudio.com/items?itemName=surjeetbanga.logline)
[![Rating](https://vsmarketplacebadges.dev/rating-short/surjeetbanga.logline.svg?color=4f46e5)](https://marketplace.visualstudio.com/items?itemName=surjeetbanga.logline&ssr=false#review-details)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/surjeetbanga/logline?label=Open%20VSX%20downloads&color=4f46e5)](https://open-vsx.org/extension/surjeetbanga/logline)
[![CI](https://github.com/SurjeetBanga/logline/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SurjeetBanga/logline/actions/workflows/ci.yml?query=branch%3Amain)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f46e5)](LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/SurjeetBanga/logline/badge)](https://scorecard.dev/viewer/?uri=github.com/SurjeetBanga/logline)

**Your app's logs, traces, and LLM calls, live inside VS Code, and ready for your AI agent.**

Run your app the way you already do: in a terminal, with F5, as a task, in Docker Compose, or instrumented with OpenTelemetry. Logline puts everything it says in one searchable panel next to your code, lines production logs up with your local run, and lets Copilot, Claude Code, or Codex read it all, redacted.

![Logline in VS Code: live logs from a checkout service, a spike in Analyze, a search for errors, the failing event with its trace and log statement, and Claude Code reading the shared logs](media/readme/demo.webp)

<!-- When the tour video is published, add its thumbnail here, linked to the video:
[![Watch the 1-minute tour](media/readme/video.webp)](VIDEO_URL) -->

## See what your app is doing

![The Logs panel with a failing request open in the inspector beside the list: its JSON, a link to its trace, the log statement that wrote it, and Break here](media/readme/logs.webp)

- **Capture anything**: terminals, F5 debug sessions in any language, tasks, log files, Docker Compose and Kubernetes services, your machine's own log (the Windows Event Log, the macOS log, or journald), and OpenTelemetry logs, traces, and metrics over HTTP or gRPC, with no collector.
- **The browser too**: open your app from Logline, and its console, uncaught errors, and network requests land in the same timeline as the server's logs, with their headers and bodies for the origins you choose, credentials redacted. A HAR file from any browser's network panel imports the same way.
- **Search like you think**: `level:error service:api`, `status:5xx`, `durationMs:>200`, `last:15m`, or `changed:true` for logs from code you changed since the last commit.
- **Read any format**: JSON, logfmt, Pino, Winston, Log4j2, and ECS, and plain text from Apache and Nginx, Django, Rails, Spring Boot, Serilog, syslog, and more, with its time, level, and fields such as `status` and `durationMs`. For a format of your own, **Parse lines like this…** writes a parsing rule from a sample line and previews it. Stack traces stay together.
- **Agent sessions too**: what Claude Code, Codex, and GitHub Copilot did in your workspace, each prompt, tool call, and reply, shows beside your app's logs, so a failed tool call sits next to the error it caused, with each session's tokens and what they cost in dollars.
- **Back to the code**: every log statement shows live hit counts, errors, and p95 durations above it, the values it logged last at the end of its line, and **Break here** stops the debugger the next time it logs.
- **Errors on the line that threw them**: the line of your code that raised a captured error is marked with the error, how often it happened, and how long ago, inline and in Problems, with a quick fix to see its logs or break there. Frames in compiled JavaScript are mapped through source maps to the source you edit. A test that failed in a local run or in CI is marked on its line too, with **Run again** for the terminal that ran it.
- **What the program held**: when the debugger stops on an exception, Logline records the exception and the locals of your own frames, redacted, as an event beside the logs, so your agent sees the state behind the error.
- **Insert Log** (Ctrl+Alt+L, Cmd+Alt+L on macOS) adds a log line for the expression at the cursor in the style the file already logs with, and its CodeLens shows the latest value it logged. One command removes every inserted line.

## Find the problem

![Analyze: logs, errors, p95 latency, and error groups, above volume stacked by level with the spike marked](media/readme/analyze.webp)

- **Analyze** shows error rate and latency over time, error groups, requests by route, status codes, and the patterns behind the noise. Drag across a spike to zoom into it or compare it with the rest, see which values set your errors apart, spot where the logs went silent, and chart any search or numeric field over time. Click anything to see its logs.
- **Requests** lists each operation your app served, with its latency and errors, from plain logs or OpenTelemetry spans; a request opens as a waterfall across services, a flame graph, or a timeline of its logs, and beside another trace to compare them. A service map shows the calls between services, databases, queues, and outside hosts.
- **LLM calls**, in the **AI** tab, list every LLM call your app makes, from OpenTelemetry GenAI spans: model, tokens, cost, cache share, latency, and the full conversation with each tool call.
- **Log doctor** flags statements that log secrets or personal data, swallow exceptions, or are too noisy, with quick fixes.

## Debug production next to local

![Compare: production errors from Datadog lined up with local runs, marked Reproduced, Fixed locally, Not seen locally, or New, with both sides of one error shown](media/readme/compare.webp)

- **Connections** search and tail Datadog, CloudWatch, Grafana Loki, Splunk, Elasticsearch and OpenSearch, Google Cloud Logging, Azure Monitor, the failed jobs of a GitHub Actions repository or a GitLab CI or Azure DevOps project (each failed test is an event of its own, marked on its line in the editor), Postgres, MySQL and Aurora (with AWS IAM sign-in), MongoDB, and SQLite logs, read-only, beside your local runs. Add one in a form that tests it and previews its log table first; **Edit** changes it later.
- **Compare** lines production errors up with your newest local runs: is it reproduced, and is your fix working? Errors from code you changed are tagged.
- **Metrics** chart a connection's queries; drag across a spike to fetch the logs from that window.

## Hand it to your agent

![The Ask agent panel: tasks to hand an agent, such as fixing the errors in view, above sharing that is on, with Claude Code reading](media/readme/share.webp)

**Logline: Set Up for My Agent** turns on capture, shares, and connects the agent in your editor in one step. **Ask agent** hands Copilot, Claude Code, Codex, or the agent in Cursor, Windsurf, or Kiro a task, such as fixing the errors in view or verifying your last change, and gives it read-only access to what you choose: everything, or specific runs. It then says which agent is reading, or the step an agent is missing before it can. Error rows have **Fix**, and Shift or Cmd click picks several rows to send together. Logs are always redacted, agents can't run anything, and **Stop sharing** cuts them off at once. Allow an agent to fetch from a connection, and it can pull production logs and compare them with your run, then verify its own fix.

**Fix** hands one error to Copilot, Claude Code, or Codex, from an error group in Analyze, an open error, or the error's mark in the editor. The agent gets the event to start from and the search for its other occurrences, and is asked to find the cause, fix it, and confirm with fresh logs. Logline then watches the error's source and says **Fixed locally** or **Still failing**. The Logs panel's **AI** tab keeps it all in one place: each fix and where it stands, with **Send back**, what is shared and which agent last read it, and your Claude Code, Codex, and Copilot sessions with their tokens, cost, and failed calls.


## The whole window at a glance

![The Logline views in the side bar: what is running, what needs attention, and the agent sessions](media/readme/overview.webp)

The **Logline** icon in the Activity Bar opens three views beside your code. **Run** starts what the workspace can run and shows each run: running, failed, or done, its local address, and its errors. **Needs attention** lists your largest groups of errors, each one click from its logs or from an agent with **Fix**, fixes an agent is working on, failing requests, and anything of Logline's that needs attention, with its fix. **Agents**, folded at the bottom, shows whether you share logs and each agent session that worked in this workspace, with its tokens. Choose a run, an error, or a session to see its logs.

## Get started

1. Install Logline in **VS Code 1.99+** from the [Marketplace](https://marketplace.visualstudio.com/items?itemName=surjeetbanga.logline). In Cursor, Windsurf, or Kiro, install it from [Open VSX](https://open-vsx.org/extension/surjeetbanga/logline).
2. Open the **Logs** panel. Start your app from **Run** in the Logline side bar, in a terminal as usual, or with F5, and its output appears: terminal capture is on by default. On a remote host such as a Codespace, click **Capture off** in the panel's status bar first.
3. Type `level:error` in the search box and press **Enter**. Click an event to open it beside the list, with everything about it.

New to it? The Logs panel welcomes you with ways to get logs in, and offers a one-minute tour once your first logs arrive, which **More actions → Take the tour** replays, and **More actions → Help** opens the guide. To try it without your own app, import [samples/demo-logs.jsonl](samples/demo-logs.jsonl) with **Logline: Import Logs**, or run the [checkout sample](samples/README.md#checkout-demo).

## Everything else

| | |
| --- | --- |
| **Save and run servers** | Save commands with **Manage servers**, start them with the workspace, and convert VS Code tasks to captured ones. |
| **Search tools** | Field and value autocomplete, include or exclude a value from any cell, saved searches that can be watched for new matches, highlight rules that color matching rows or every row with one value, such as a `requestId`, markers between rows at a save or a restart, pinned events, and surrounding logs from the same run. |
| **Rows** | Repeated lines fold into one row with a count such as `×37`, an optional column shows how long after the row before each was logged, and times show in your zone, UTC, or any IANA time zone. |
| **Import and export** | Import JSONL, JSON, CSV, plain text, or HAR files; export JSONL, JSON, CSV, or Markdown for AI tools, redacted by default. |
| **Retention** | Keeps the newest logs within a memory budget you set, optionally written to disk. |
| **Where it lives** | The Logs sit in the panel, the secondary side bar (VS Code 1.104 or later), or an editor tab: **Logline: Open Logs in Side Bar**, **in Panel**, or **in New Tab**. |
| **Outside the panel** | A status bar item counts captured logs and errors without interrupting you, another shows today's tokens across your agents, what they cost, and Codex's fullest plan limit, with the last 7 days and this month on hover, and opens the **Agents** view, and **Open in Logline** shows a `.log` or `.jsonl` file. |
| **Troubleshooting** | The check mark in the Logs panel's status bar opens a Status panel for capture, the OpenTelemetry receiver, agents, log issues, and memory, and **Logline: Show Status** shows what is on, off, or broken, with the fix. |
| **Feedback** | **More actions → Send feedback…** suggests a feature or votes on what to build next. |


## Privacy

Logline keeps your logs on your machine. Nothing from them leaves it unless you share it with an agent or query a connection you added. Logline does send anonymous usage counts, such as which features are used and how long they take, so we can see what to improve: never log content, searches, paths, or names. They follow VS Code's telemetry setting, and `logline.telemetry.enabled` turns them off for Logline only. [PRIVACY.md](PRIVACY.md) lists exactly what is sent.

## Learn more

- [Usage reference](docs/usage.md): every feature, setting, and query.
- [Changelog](CHANGELOG.md): what changed in each release.
- [Privacy](PRIVACY.md): the anonymous usage counts Logline sends, and how to turn them off.
- [Contributing](CONTRIBUTING.md) and [architecture](ARCHITECTURE.md): build, test, and send a pull request.

## License

[MIT](LICENSE)
