// Prints the latest stable VS Code version, such as 1.107.0. CI runs stable under that number rather than as
// `stable`, so its cached download is replaced when a new stable comes out. Retries, since the API sometimes fails.
const RELEASES = 'https://update.code.visualstudio.com/api/releases/stable';
const ATTEMPTS = 4;

for (let attempt = 1; ; attempt++) {
  try {
    const response = await fetch(RELEASES, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const [version] = await response.json();
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`unexpected version ${JSON.stringify(version)}`);
    console.log(version);
    break;
  } catch (error) {
    if (attempt === ATTEMPTS) {
      console.error(`Could not read the latest stable VS Code from ${RELEASES}: ${error.message}`);
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
}
