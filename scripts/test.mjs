import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, readdirSync, writeFileSync } from 'node:fs';

// --coverage measures the TypeScript sources (through source maps) and fails below these floors,
// set just under the current numbers so coverage can only drop by a small margin. They are measured
// on Node 22 (.nvmrc, CI), which counts lines without code, such as type declarations, as uncovered;
// newer Node versions report higher line coverage for the same tests.
const COVERAGE_FLOORS = { lines: 90, branches: 85, functions: 86 };
// The Logs panel (src/webview) has floors of its own, read from lcov.info, so that the totals cannot
// hide a drop in it.
const PANEL = 'src/webview/';
const PANEL_FLOORS = { lines: 95, branches: 86, functions: 90 };
const coverage = process.argv.includes('--coverage');
// --coverage also writes coverage/: summary.md (the table), report.txt (the full test output), and lcov.info for
// coverage tools and editor extensions. CI keeps the folder as an artifact.
const report = 'coverage/report.txt';

rmSync('out-tests', { recursive: true, force: true });
if (coverage) {
  rmSync('coverage', { recursive: true, force: true });
  mkdirSync('coverage');
}
for (const args of [
  ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.test.json'],
  ['--check', 'media/viewer.js'],
  ['--test'],
]) {
  if (args[0] === '--test') {
    if (coverage) {
      args.unshift('--enable-source-maps');
      args.push(
        '--experimental-test-coverage',
        '--test-coverage-exclude=**/*.test.ts',
        '--test-coverage-exclude=**/src/test/**',
        ...Object.entries(COVERAGE_FLOORS).map(([kind, floor]) => `--test-coverage-${kind}=${floor}`),
        '--test-reporter=spec',
        '--test-reporter-destination=stdout',
        '--test-reporter=spec',
        `--test-reporter-destination=${report}`,
        '--test-reporter=lcov',
        '--test-reporter-destination=coverage/lcov.info',
      );
    }
    args.push(
      ...readdirSync('out-tests', { recursive: true })
        .filter((name) => name.endsWith('.test.js'))
        .map((name) => `out-tests/${name}`),
    );
  }
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (args.includes('--test') && coverage) {
    const lines = readFileSync(report, 'utf8').split('\n');
    const start = lines.findIndex((line) => line.includes('start of coverage report'));
    const table = lines.slice(start + 1).filter((line) => !line.includes('end of coverage report'));
    const floors = Object.entries(COVERAGE_FLOORS)
      .map(([kind, floor]) => `${kind} ${floor}%`)
      .join(', ');
    const panel = panelCoverage();
    const panelLine = Object.entries(PANEL_FLOORS)
      .map(([kind, floor]) => `${kind} ${panel[kind].toFixed(2)}% (minimum ${floor}%)`)
      .join(', ');
    const summary = `## Test coverage\n\nMinimum: ${floors}. Measured on ${process.version}.\n\n${PANEL}: ${panelLine}.\n\n\`\`\`\n${table.map((line) => line.replace(/^ℹ ?/, '')).join('\n')}\n\`\`\`\n`;
    writeFileSync('coverage/summary.md', summary);
    // The coverage table on the workflow run's summary page.
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    console.log(`${PANEL}: ${panelLine}`);
    const low = Object.entries(PANEL_FLOORS).filter(([kind, floor]) => panel[kind] < floor);
    for (const [kind, floor] of low)
      console.error(`${PANEL} ${kind} coverage (${panel[kind].toFixed(2)}%) is below the minimum (${floor}%)`);
    if (low.length && result.status === 0) process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** Line, branch, and function coverage of the files under PANEL, in percent, from lcov.info. */
function panelCoverage() {
  const counts = { LF: 0, LH: 0, BRF: 0, BRH: 0, FNF: 0, FNH: 0 };
  let inPanel = false;
  for (const record of readFileSync('coverage/lcov.info', 'utf8').split('\n')) {
    const colon = record.indexOf(':');
    const key = record.slice(0, colon);
    const value = record.slice(colon + 1);
    if (key === 'SF') inPanel = value.replaceAll('\\', '/').startsWith(PANEL);
    else if (inPanel && key in counts) counts[key] += Number(value);
  }
  const percent = (hit, found) => (found ? (hit / found) * 100 : 100);
  return {
    lines: percent(counts.LH, counts.LF),
    branches: percent(counts.BRH, counts.BRF),
    functions: percent(counts.FNH, counts.FNF),
  };
}
