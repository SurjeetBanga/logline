/**
 * Follow Docker Container and Follow Kubernetes Pods: list what is running, pick, and follow each pick as
 * a run of its own. `docker` and `kubectl` are started without a shell.
 */

import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import * as vscode from 'vscode';
import {
  DOCKER_LIST_ARGS,
  dockerFollowCommand,
  MAX_CONTAINERS_FOLLOWED,
  parseDockerContainers,
  type FollowCommand,
} from '../core/docker';
import { locateTool, TOOL_MISSING, toolProblem, type ContainerTool, type ToolFailure } from '../core/followed-tool';
import {
  CURRENT_CONTEXT_ARGS,
  isContext,
  isNamespace,
  kubeFollowCommand,
  listNamespacesArgs,
  listPodsArgs,
  logStreams,
  MAX_LOG_STREAMS,
  namespaceArgs,
  parseNamespaces,
  parsePods,
  sharedSelectors,
  type KubeTarget,
  type Pod,
} from '../core/kubernetes';
import type { LogsController } from './logs-controller';

type Controller = Pick<LogsController, 'runner' | 'registry'>;

export interface ToolHost {
  platform: string;
  env: Record<string, string | undefined>;
  /** How long a listing command may take, in ms. */
  timeoutMs: number;
}

const HOST: ToolHost = { platform: process.platform, env: process.env, timeoutMs: 15_000 };
const OUTPUT_LIMIT = 16 * 1024 * 1024;

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

type Answer = { ok: true; stdout: string } | { ok: false; failure: ToolFailure };

function ask(file: string, args: string[], host: ToolHost): Promise<Answer> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { env: host.env, timeout: host.timeoutMs, maxBuffer: OUTPUT_LIMIT, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true, stdout });
        const code: unknown = error.code;
        const tooMuch = code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
        resolve({
          ok: false,
          failure: {
            stderr: stderr || (typeof code === 'string' && !tooMuch ? error.message : ''),
            tooMuch,
            timedOut: !tooMuch && error.killed === true,
            exitCode: typeof code === 'number' ? code : undefined,
          },
        });
      },
    );
  });
}

const progress = <T>(title: string, work: () => Promise<T>): Thenable<T> =>
  vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, work);

/** The program's path, after checking trust; says why when there is none. */
function prepare(tool: ContainerTool, what: string, host: ToolHost): string | undefined {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage(`Trust this workspace before following ${what}.`);
    return undefined;
  }
  const file = locateTool(tool, host.platform, host.env, isExecutable);
  if (!file) void vscode.window.showWarningMessage(TOOL_MISSING[tool]);
  return file;
}

function follow(controller: Controller, tool: ContainerTool, file: string, command: FollowCommand): void {
  const { id: serverId, label, args, split, containerSource } = command;
  let id: string | undefined;
  id = controller.runner.run(
    file,
    undefined,
    { id: serverId, label, split, containerSource },
    undefined,
    undefined,
    args,
    (code) => {
      // What the program printed about its failure is in the run; only a silent one needs saying.
      const record = id ? controller.registry.records.get(id) : undefined;
      if (!record || record.status !== 'failed' || record.events > 0) return;
      void vscode.window.showWarningMessage(
        `Logline could not follow ${label}: ${record.error ?? `${tool} exited with code ${code}`}. Run \`${tool} logs\` for it in a terminal to see why.`,
      );
    },
  );
}

export async function followDockerContainers(controller: Controller, host: ToolHost = HOST): Promise<void> {
  const docker = prepare('docker', 'a Docker container', host);
  if (!docker) return;
  const listed = await progress('Listing Docker containers…', () => ask(docker, DOCKER_LIST_ARGS, host));
  if (!listed.ok) {
    void vscode.window.showWarningMessage(toolProblem('docker', listed.failure));
    return;
  }
  const containers = parseDockerContainers(listed.stdout);
  if (!containers.length) {
    void vscode.window.showWarningMessage(
      'No Docker containers are running. Start one, with `docker compose up` or `docker start`, then try again.',
    );
    return;
  }
  const picked = await vscode.window.showQuickPick(
    containers.map((container) => ({
      label: container.name,
      description: container.image,
      detail: container.status,
      container,
    })),
    {
      title: 'Follow Docker containers',
      placeHolder: 'Each one picked is a source of its own',
      canPickMany: true,
      matchOnDescription: true,
    },
  );
  if (!picked?.length) return;
  if (picked.length > MAX_CONTAINERS_FOLLOWED) {
    void vscode.window.showWarningMessage(
      `Logline follows at most ${MAX_CONTAINERS_FOLLOWED} containers at once. Pick fewer.`,
    );
    return;
  }
  for (const { container } of picked) {
    const command = dockerFollowCommand(container);
    if (command) follow(controller, 'docker', docker, command);
  }
  await vscode.commands.executeCommand('logline.showLogs');
}

type PodItem = vscode.QuickPickItem & { target?: KubeTarget };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function podItems(pods: readonly Pod[]): PodItem[] {
  const selectors = sharedSelectors(pods).map(({ selector, pods: matched }): PodItem => ({
    label: selector,
    description: plural(matched.length, 'pod'),
    detail: matched.map((pod) => pod.name).join(', '),
    target: { selector: { selector, pods: matched } },
  }));
  const each = pods.map((pod): PodItem => ({
    label: pod.name,
    description: `${pod.status} · ${pod.ready}/${pod.containers.length} ready · ${plural(pod.restarts, 'restart')}`,
    target: { pod },
  }));
  if (!selectors.length) return each;
  const separator = (label: string): PodItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
  return [separator('Labels shared by several pods'), ...selectors, separator('Pods'), ...each];
}

/** The picker for one namespace: what was picked, `namespace` to change it, or undefined when closed. */
function pickPods(
  context: string,
  namespace: string,
  pods: readonly Pod[],
): Promise<KubeTarget[] | 'namespace' | void> {
  const picker = vscode.window.createQuickPick<PodItem>();
  picker.title = `Follow pods · ${context} · ${namespace}`;
  picker.placeholder = pods.length
    ? 'A label follows the pods it matches now. The button above changes namespace.'
    : `No pods in ${namespace}. Change namespace with the button above.`;
  picker.canSelectMany = true;
  picker.matchOnDescription = true;
  picker.ignoreFocusOut = true;
  picker.buttons = [{ iconPath: new vscode.ThemeIcon('symbol-namespace'), tooltip: 'Change namespace' }];
  picker.items = podItems(pods);
  return new Promise((resolve) => {
    const done = (result: KubeTarget[] | 'namespace' | void) => {
      resolve(result);
      picker.dispose();
    };
    picker.onDidTriggerButton(() => done('namespace'));
    picker.onDidAccept(() => done(picker.selectedItems.flatMap((item) => (item.target ? [item.target] : []))));
    picker.onDidHide(() => done());
    picker.show();
  });
}

/** Choose a namespace from the cluster's list, or type one where listing them is not allowed. */
async function pickNamespace(kubectl: string, context: string, host: ToolHost): Promise<string | undefined> {
  const listed = await progress('Listing namespaces…', () => ask(kubectl, listNamespacesArgs(context), host));
  const namespaces = listed.ok ? parseNamespaces(listed.stdout) : undefined;
  if (namespaces?.length)
    return vscode.window.showQuickPick(namespaces, { title: `Namespace · ${context}`, ignoreFocusOut: true });
  const typed = await vscode.window.showInputBox({
    title: `Namespace · ${context}`,
    prompt: 'Your account cannot list namespaces: type the one to use',
    ignoreFocusOut: true,
    validateInput: (value) => (isNamespace(value.trim()) ? undefined : 'Lower-case letters, digits, and -.'),
  });
  return typed && isNamespace(typed.trim()) ? typed.trim() : undefined;
}

export async function followKubernetesPods(controller: Controller, host: ToolHost = HOST): Promise<void> {
  const kubectl = prepare('kubectl', 'Kubernetes pods', host);
  if (!kubectl) return;
  const current = await ask(kubectl, CURRENT_CONTEXT_ARGS, host);
  const context = current.ok ? current.stdout.trim() : '';
  if (!current.ok || !isContext(context)) {
    void vscode.window.showWarningMessage(
      toolProblem('kubectl', current.ok ? { stderr: 'current-context is not set' } : current.failure),
    );
    return;
  }
  const configured = await ask(kubectl, namespaceArgs(context), host);
  const named = configured.ok ? configured.stdout.trim() : '';
  let namespace = isNamespace(named) ? named : 'default';
  for (;;) {
    const listed = await progress(`Listing pods in ${namespace}…`, () =>
      ask(kubectl, listPodsArgs(context, namespace), host),
    );
    const pods = listed.ok ? parsePods(listed.stdout) : undefined;
    if (!pods) {
      const message = toolProblem(
        'kubectl',
        listed.ok ? { stderr: 'kubectl printed no list of pods' } : listed.failure,
      );
      // Another namespace may be allowed where this one is not.
      const choice = await vscode.window.showWarningMessage(message, 'Change Namespace');
      if (choice !== 'Change Namespace') return;
    } else {
      const picked = await pickPods(context, namespace, pods);
      if (!picked) return;
      if (picked !== 'namespace') {
        if (!picked.length) return;
        for (const target of picked) {
          const command = kubeFollowCommand(context, namespace, target);
          if (command) follow(controller, 'kubectl', kubectl, command);
          else if (logStreams(target) > MAX_LOG_STREAMS)
            void vscode.window.showWarningMessage(
              `That selector matches ${logStreams(target)} containers, and Logline follows at most ${MAX_LOG_STREAMS} at once. Pick a narrower label, or single pods.`,
            );
        }
        await vscode.commands.executeCommand('logline.showLogs');
        return;
      }
    }
    const next = await pickNamespace(kubectl, context, host);
    if (next) namespace = next;
    // Closing the namespace picker goes back to the pods, except after a failure, which would repeat.
    else if (!pods) return;
  }
}
