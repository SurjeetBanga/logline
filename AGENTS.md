# Logline

A VS Code extension that captures logs from terminals, debug sessions, tasks, files, and OpenTelemetry into one searchable view, and shares them with AI agents. [CONTRIBUTING.md](CONTRIBUTING.md) is the contributor guide and [ARCHITECTURE.md](ARCHITECTURE.md) the design reference; read the parts you need before changing code.

## Commands

- `npm run check`: compile, typecheck, lint, format check, and unit tests. Run it before you finish.
- `npm run format`: format with Prettier.
- `npm test`: unit tests only. `npm run coverage` also enforces the coverage minimums in `scripts/test.mjs`; add tests rather than lowering them.
- `npm run perf:compare -- --base <dir>`: compares performance with another build; CI fails a pull request whose hot paths are more than 15% slower than its base or than the baseline in `.github/performance-baseline`, or whose payloads or retained memory grow by more than 5%. Add a case to `scripts/benchmark.mjs` for a new hot path.
- `npm run test:layout`: the Logs panel in headless Chromium with `@playwright/test` (`src/test/ui`, `playwright.config.ts`): its layout at three panel sizes, failing when the page itself scrolls, and its keyboard, pointer, and focus behaviour. Run it after changing `media/viewer.css`, the panel's markup, or how `src/webview` handles input. A failure keeps a trace in `test-results/`. Needs `npx playwright install chromium` once. Where that download is blocked but a Chromium is installed, run `npx playwright test -c <config>` with a config outside the repository that spreads `playwright.config.ts` and sets `use.launchOptions.executablePath` to that Chromium.
- `npm run test:browser`: browser capture against a real headless Chromium; run it after changing `src/capture/browser-capture.ts` or `src/core/browser-events.ts`. Uses the same Chromium as `test:layout`, or an installed browser.
- `npm run test:e2e`: the Logs panel inside a real VS Code, driven with Playwright's Electron support (`src/test/e2e`): a command run through Logline shows its rows, a row opens in the inspector, and a search narrows the rows, with VS Code's own Content Security Policy and theme. Run it after changing how the host and the panel talk, `src/vscode/webview-html.ts`, or the panel's first-run flow. Downloads the latest stable VS Code into `.vscode-test` the first time (`VSCODE_VERSION` picks another). A failure keeps a trace and a screenshot in `test-results/e2e/`.
- `npm run smoke`: the extension in a real VS Code; needs a desktop VS Code, or `VSCODE_VERSION=stable` to download one.

## Rules

- Layers: `src/core` imports no other layer; `capture`, `storage`, `transfer`, and `protocol` import only `core`; `src/mcp` imports only `protocol`; `src/webview` imports only `core` at runtime; only `src/vscode` and `src/extension.ts` import `vscode`. `src/architecture.test.ts` enforces this.
- Source files stay under 800 lines (`src/architecture.test.ts`); split a module that would grow past it rather than raising a ceiling.
- Tests sit next to the module they test. Build secret-shaped strings (tokens, keys) at runtime, never as literals: GitHub push protection rejects them.
- After changing `src/webview/`, run `npm run compile` and commit the regenerated `media/viewer.js` and `media/overview.js`.
- Describe user-facing changes under `## Unreleased` in `CHANGELOG.md`, and update `docs/usage.md` when behavior or settings change.
- Describe features on their own terms in docs, changelogs, commits, and pull requests; do not say they were borrowed from another product.

## Releases

Follow "Releases" in [CONTRIBUTING.md](CONTRIBUTING.md). In a cloud session:

- Open the release pull request from `release/<version>`; pushing that branch works.
- Merge it once CI is green, then check that `origin/main` is its merge commit.
- Pushing a tag is refused (HTTP 403), so do not retry it. Give the maintainer the merge commit's short hash and these commands for a Codespace terminal:

  ```sh
  git fetch origin
  git tag v<version> <merge-commit>
  git push origin v<version>
  ```

- Once they have pushed the tag and approved the `release` environment, check that the tag points at the merge commit, the Release run succeeded, and the GitHub release has `logline-<version>.vsix` and `logline-<version>.vsix.intoto.jsonl` attached.

## Commits and pull requests

- Author commits as `Surjeet Banga <31071557+SurjeetBanga@users.noreply.github.com>`.
- Do not add `Co-Authored-By`, `Claude-Session`, or other AI attribution trailers to commit messages.
- Do not add "Generated with …" footers, or agent session links, to pull request descriptions, commit messages, or comments.
