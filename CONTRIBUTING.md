# Contributing to Logline

Thanks for helping. Bug reports, ideas, and pull requests are all welcome.

- **Bugs and ideas**: open an issue with the bug report or feature request form.
- **Security problems**: report them privately as described in [SECURITY.md](SECURITY.md).
- **Larger changes**: open an issue first so we can agree on the approach before you write the code.

## Set up

You need Node.js 22 (`nvm use` reads `.nvmrc`) and VS Code 1.99 or later.

```sh
npm ci
npm run check
```

Press **F5** and choose **Run Logline** to start an Extension Development Host with your build. `npm run watch` rebuilds as you edit.

## How the code is organized

[ARCHITECTURE.md](ARCHITECTURE.md) describes the layers, who owns what state, and how the host and the webview talk. The layer rules are enforced: `src/architecture.test.ts` fails when, for example, code in `src/core` imports `vscode`. It also fails when a source file grows past 1000 lines: split it into modules instead of raising the limit.

The webview's source is `src/webview/`. `npm run compile` bundles the Logs panel into `media/viewer.js` and the side bar's **Agents** view into `media/agents.js`, which are committed: rebuild and commit them with your change. The side bar's **Run** and **Needs attention** views are native trees (`src/vscode/overview/`) with no webview page. CI fails if it is out of date.

A failure in the panel's own script is reported in usage data with the line and column in `media/viewer.js` where it was thrown. To find its source, check out the version that reported it and run `node scripts/build.mjs --locate <line>:<column>`, which prints the file, line, and column in `src/` without writing anything.

## Checks

| Command | What it does |
| --- | --- |
| `npm run check` | Compiles, type-checks, lints, checks formatting, and runs the tests. Run it before opening a pull request. |
| `npm run format` | Formats the code with Prettier. |
| `npm run lint` | Finds promises that are neither awaited nor handled. |
| `npm test` | Runs the unit tests only. |
| `npm run coverage` | Runs the unit tests and measures coverage of the TypeScript sources. It fails when line, branch, or function coverage, overall or of the Logs panel (`src/webview`), falls below the minimums in `scripts/test.mjs`. CI runs it on Linux. |
| `npm run benchmark` | Measures the hot paths (ingestion, search, analysis, snapshots, and more) and the sizes of messages and retained memory. |
| `npm run perf:compare -- --base <dir>` | Compares this build with the one in `<dir>` and fails when a case is more than 15% slower or a size grows by more than 5%. CI also compares with the baseline commit in `.github/performance-baseline`, so small slowdowns cannot add up past 15%. |
| `npm run test:layout` | Runs the Logs panel's browser tests in `src/test/ui` with `@playwright/test`. `layout.spec.ts` opens the panel in headless Chromium at a short size and two narrow ones (the projects in `playwright.config.ts`), clicks through every tab, the rails, and the Connections tab and its form, opens an event, a trace, and an AI call in the inspector at each size, and fails if the page itself scrolls or grows larger than the panel, or a control is out of reach. `summary.spec.ts` does the same for the summary a search ends in, and works it from the keyboard. `behaviour.spec.ts` checks what needs real input: moving between events with the arrow keys and where focus goes, opening a row, the order columns give way in, the inspector's position and resizing, the Connections tab and its form, and the menus; `analysis.spec.ts` does the same for Analyze's sections, zoom, gaps, Requests table, and series. `a11y.spec.ts` opens every tab, the inspector with an event, a trace, and an AI call, the Connection form, the menus, the About dialog, and the status panel in each of VS Code's default themes, and fails on serious or critical problems axe finds, colour contrast among them. The tests find controls by their role and name, as a screen reader would, so a control that loses its name fails them too. A failed test keeps a trace and a screenshot in `test-results/` (`npx playwright show-trace <file>`); `npx playwright show-report` opens the report. `npx playwright test -g <name>` runs some of them. Run `npx playwright install chromium` once first. |
| `npm run test:themes` | Starts VS Code in each of its default themes and writes the colours a webview gets to `src/test/ui/themes/`, for the panel's browser tests. See [Tests](#tests). |
| `npm run test:browser` | Runs browser capture against a real headless Chromium (Playwright's, or a browser installed on your machine) and checks the console, error, and request events it produces. Run it after changing `src/capture/browser-capture.ts` or `src/core/browser-events.ts`. |
| `npm run test:e2e` | Starts the latest stable VS Code with Playwright's Electron support, the compiled extension loaded from this folder, and a fresh profile and workspace, then drives the real Logs panel through VS Code's webview frames (`src/test/e2e`). It runs a command with Logline: Run Command and checks its JSON lines appear with their levels, under the panel's Content Security Policy and in the theme VS Code gives it; opens a row in the inspector and checks its fields; and checks a search narrows the rows. Any error or Content Security Policy violation in the panel fails the test. VS Code is downloaded into `.vscode-test` the first time; set `VSCODE_VERSION` to run another version. A failed test keeps a trace and a screenshot in `test-results/e2e/` (`npx playwright show-trace <file>`). On Linux without a display, run it under `xvfb-run -a`. |
| `npm run smoke` | Starts a real VS Code with the extension and runs the smoke test. Set `VSCODE_VERSION=stable` to download VS Code instead of using your installed `code`. |

CI runs the checks and the tests on Linux, Windows, and macOS, checks pull requests for new dependencies with known vulnerabilities, compares performance with the base branch, checks the panel's layout and browser capture in headless Chromium, drives the Logs panel inside the latest stable VS Code, then runs the smoke test on the packaged extension in the oldest VS Code `engines.vscode` allows and the latest stable. A pull request can be merged only when **CI passed** is green.

## Tests

- Put a test next to the module it tests: `src/core/query/query.test.ts` tests `src/core/query/query.ts`.
- Test `core`, `capture`, and `storage` modules directly. Only tests of VS Code adapters need `withVscode` from `src/test/vscode-mock.ts`, given a `vscode` module built with `fakeVscode()` from `src/test/vscode-fake.ts`. It records notices, commands, settings, the clipboard, and status bar items, and is checked against the real API, so a fake with the wrong shape does not compile; pass what else a test needs as overrides.
- Test the Logs panel with `viewer()` from `src/test/webview-harness.ts`, which starts the whole panel against a fake DOM, and put the test next to the module it mostly exercises: `src/webview/table/controller.test.ts` for the table.
- `src/mcp/server.test.ts` compares what MCP agents see (`initialize`, `tools/list`, `prompts/list`) with `src/mcp/tools.snapshot.json`. After changing a tool's name, description, or schema in `package.json`, run `UPDATE_SNAPSHOTS=1 npm test` and review the snapshot's diff.
- Property tests use `fast-check` through `src/test/fuzz.ts`, which fixes the seed so CI runs the same cases every time and keeps the run counts small. `FUZZ_RUNS=100 npm test` runs a hundred times as many cases, and `FUZZ_SEED=<number>` picks another seed. When a property fails, fix the code and keep the counterexample it prints as a plain test; do not loosen the property.
- Use made-up log data. Build strings that look like real credentials at runtime (for example, `['ghp', 'x'.repeat(36)].join('_')`), because GitHub blocks pushes that contain them literally.
- `src/test/ui/visual.spec.ts` compares screenshots of the Logs panel's key states (the Logs tab in each default theme, the first-run welcome, the inspector, a trace with a span open, Analyze, the Connections tab and its form, the Add logs menu, the status panel, and the narrowest side bar) with the references in `src/test/ui/__screenshots__/linux`. Text renders differently on each platform, so only Linux references are committed: the `visual` project runs on Linux, and elsewhere only when `UPDATE_SNAPSHOTS` is set (which writes untracked pictures in a `darwin` or `win32` folder you can look at), so `npm run test:layout` stays green on a Mac. CI fails on a difference, and the diff images are in the `panel-tests-other` artifact. After an intended change to the panel's looks, refresh the references: run the **Screenshots** workflow from the Actions tab on your branch, download its `screenshots` artifact with `gh run download <run> -n screenshots -D src/test/ui/__screenshots__/linux`, look at the pictures, and commit them with the change.
- The panel's browser tests show it in VS Code's own theme colours. `src/test/ui/themes/` holds what VS Code gives a webview in Dark Modern, Light Modern, Dark High Contrast, and Light High Contrast: the `--vscode-*` properties, the body's theme class and `data-vscode-theme-*` attributes, and VS Code's default webview styles (`webview-defaults.css`). The `openPanel` fixture applies Dark Modern unless a project in `playwright.config.ts` sets another `theme`. To refresh them after a VS Code release, run `npm run test:themes`: it starts the latest stable VS Code once per theme (set `VSCODE_VERSION` for another build) with `src/test/theme-capture.ts` as its test runner, which opens a webview and writes what its page received. Commit the changed files with the tests they affect.

## Performance

The `performance` job in CI compares your branch with the branch it merges into. To run the same comparison locally:

```sh
git worktree add ../logline-main main
(cd ../logline-main && npm ci && npm run compile)
npm run compile
npm run perf:compare -- --base ../logline-main
```

Each pull request gets a comment with the performance table and one with the coverage table, updated on every push; the full results are artifacts of the run.

If you add or change a hot path (something that runs per captured line, per search, or per refresh), add a case for it to `scripts/benchmark.mjs`. A change that is slower on purpose, because it does more, needs a note in the pull request, and may move the baseline in `.github/performance-baseline` to its own merge.

## Changelog and documentation

- Describe user-facing changes under `## Unreleased` at the top of [CHANGELOG.md](CHANGELOG.md), in the section that fits: **Behavior changes**, **Changes**, **Performance**, **Security**, or **Fixes**. Write for users: what they can do now, or what works that did not.
- Update [docs/usage.md](docs/usage.md) when behavior or settings change, and [README.md](README.md) for headline features.

## Pull requests

- Keep each pull request to one change, and fill in the template.
- Write commit messages as an imperative summary of what the change does (`Report a failed read of a followed file instead of dropping it`), with a body that explains why when it is not obvious.
- Releases are made by the maintainer, from a version tag; see [Releases](#releases).

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE). Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Releases

To release, open a pull request from a branch named `release/<version>` (the Release run is titled after its merge commit, "Merge pull request #N from SurjeetBanga/release/<version>") that sets the new version in `package.json` (`npm version <version> --no-git-tag-version`), renames `## Unreleased` in `CHANGELOG.md` to `## <version> — <date>`, and updates the guide's cards in `src/vscode/onboarding/guide-content.ts` and the release highlights in `src/vscode/onboarding/guide-releases.ts` (keep their section IDs aligned with the guide, and mark the sections with new cards `isNew`); a patch release only sets the version and dates the changelog, without guide highlights. Check the bundled model prices in `src/core/model-prices.ts` against Anthropic's and OpenAI's pricing pages; when one changed or a new model came out, update the table and `PRICES_AS_OF` in the release pull request and say so in the changelog. When the panel looks different, run `npm run screenshots` to refresh the README's images in `media/readme/`. Merge it last, after every other pull request for the release, so the commit the tag points to is the release's own merge. After it merges, tag the merge commit and push the tag:

```sh
git tag v<version> origin/main
git push origin v<version>
```

The tag needs the `v`: the workflow runs only for `v*` tags. Do not create the GitHub release yourself, since the workflow creates it and fails if one exists. To tag from the web instead, use **Draft a new release** with tag `v<version>` and target `main`, publish it, and delete that release (keeping the tag) before approving the run.

The Release workflow checks the tag against `package.json` and `CHANGELOG.md`, finds the CI run that tested the commit when it reached main (and stops when that run failed or its VSIX expired after 14 days: rerun CI on main for the commit, then push the tag again), audits the dependencies again, checks the VSIX's build provenance, and waits for approval in the `release` environment. It then publishes the VSIX that CI built and tested to the VS Code Marketplace and Open VSX, and creates the GitHub release with that version's changelog, the VSIX, and its build provenance (`logline-<version>.vsix.intoto.jsonl`) attached. Nothing is published from a laptop.
