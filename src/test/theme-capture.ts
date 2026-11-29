import { writeFile } from 'node:fs/promises';
import * as vscode from 'vscode';

// Run inside a VS Code started by scripts/capture-themes.mjs, with workbench.colorTheme set to one theme. Opens a
// webview and writes what VS Code gave its page: the --vscode-* properties on <html>, the body's theme class and
// data attributes, and the default styles VS Code puts ahead of the page's own. The panel's browser tests apply
// them (src/test/ui/panel.ts), so their colours are the ones the panel has in that theme.

const THEME_CLASSES = new Set(['vscode-dark', 'vscode-light', 'vscode-high-contrast', 'vscode-high-contrast-light']);

interface Captured {
  variables: Record<string, string>;
  bodyClass: string[];
  attributes: Record<string, string>;
  defaultStyles: string;
}

export async function run(): Promise<void> {
  const result = process.env.LOGLINE_THEME_RESULT!;
  const theme = process.env.LOGLINE_THEME!;
  try {
    const active = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
    if (active !== theme) throw new Error(`The theme is ${active}, not ${theme}`);
    const captured = await capture();
    if (captured.attributes['data-vscode-theme-id'] !== theme)
      throw new Error(`The webview has ${captured.attributes['data-vscode-theme-id']}, not ${theme}`);
    await writeFile(result, JSON.stringify({ passed: true, version: vscode.version, ...captured }));
  } catch (error) {
    await writeFile(result, JSON.stringify({ passed: false, error: String(error) }));
  }
}

async function capture(): Promise<Captured> {
  const panel = vscode.window.createWebviewPanel('logline.themeCapture', 'Theme capture', vscode.ViewColumn.One, {
    enableScripts: true,
  });
  try {
    const message = new Promise<Captured>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The webview sent nothing within 30 seconds')), 30000);
      panel.webview.onDidReceiveMessage((data: Captured) => {
        clearTimeout(timer);
        resolve(data);
      });
    });
    panel.webview.html = PAGE;
    const data = await message;
    return { ...data, bodyClass: data.bodyClass.filter((name) => THEME_CLASSES.has(name)) };
  } finally {
    panel.dispose();
  }
}

// The page waits until VS Code has set the theme's colours, then reports them, sorted so a refresh diffs cleanly.
const PAGE = `<!DOCTYPE html>
<html>
<head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-capture';">
</head>
<body>
<script nonce="capture">
const vscode = acquireVsCodeApi();
const report = () => {
  const style = document.documentElement.style;
  if (!style.getPropertyValue('--vscode-editor-background')) return setTimeout(report, 50);
  const variables = {};
  for (const name of Array.from(style).filter((name) => name.startsWith('--vscode-')).sort())
    variables[name] = style.getPropertyValue(name).trim();
  const attributes = {};
  for (const { name, value } of Array.from(document.body.attributes))
    if (name.startsWith('data-vscode-')) attributes[name] = value;
  vscode.postMessage({
    variables,
    bodyClass: Array.from(document.body.classList),
    attributes,
    defaultStyles: document.getElementById('_defaultStyles')?.textContent ?? '',
  });
};
report();
</script>
</body>
</html>`;
