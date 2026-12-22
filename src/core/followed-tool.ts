/**
 * What the Docker and Kubernetes pickers share: where the `docker` or `kubectl` program is, and what to
 * tell someone when it cannot answer.
 */

import * as path from 'node:path';

export type ContainerTool = 'docker' | 'kubectl';

/**
 * The program's full path from `PATH`. A process started by name alone on Windows is looked up in the
 * current folder first, so only absolute `PATH` entries are searched, and only for an executable Node can
 * start without a shell.
 */
export function locateTool(
  tool: ContainerTool,
  platform: string,
  env: Record<string, string | undefined>,
  isExecutable: (file: string) => boolean,
): string | undefined {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const folders = ((windows ? (env.Path ?? env.PATH) : env.PATH) ?? '')
    .split(windows ? ';' : ':')
    .map((folder) => (windows ? folder.replace(/^"|"$/g, '') : folder))
    .filter((folder) => paths.isAbsolute(folder));
  return folders.map((folder) => paths.join(folder, windows ? `${tool}.exe` : tool)).find(isExecutable);
}

/** How a listing command failed. */
export interface ToolFailure {
  stderr: string;
  /** It did not answer in time and was stopped. */
  timedOut?: boolean;
  /** It printed more than Logline reads. */
  tooMuch?: boolean;
  exitCode?: number;
}

export const TOOL_MISSING: Record<ContainerTool, string> = {
  docker:
    'Logline found no docker on your PATH. Install Docker Desktop or Docker Engine, then restart the editor so it sees the new PATH.',
  kubectl: 'Logline found no kubectl on your PATH. Install kubectl, then restart the editor so it sees the new PATH.',
};

type Rule = [RegExp, string];

// The first rule that matches wins: a sign-in that failed also reads as a server that cannot be reached.
const RULES: Record<ContainerTool, Rule[]> = {
  docker: [
    [
      /permission denied|access is denied/i,
      'You may not use the Docker daemon. On Linux, add your user to the docker group and sign in again; on Windows, to the docker-users group.',
    ],
    [
      /cannot connect to the docker daemon|error during connect|failed to connect to the docker api|docker daemon is not running|connection refused|docker_engine|dockerdesktop/i,
      'The Docker daemon did not answer. Start Docker Desktop or the Docker service, check `docker context ls`, then try again.',
    ],
  ],
  kubectl: [
    [
      /executable \S+ not found|no such file or directory.*(auth-plugin|kubelogin)|(auth-plugin|kubelogin).*not found/i,
      'The sign-in helper your kubeconfig names is not installed or not on your PATH. Install it, then restart the editor.',
    ],
    [
      /unauthorized|must be logged in|token\b.*\bexpired|expired\b.*\btoken|expiredtoken|sso (session|token)|reauthentication|invalid_grant|aadsts|certificate has expired|getting credentials/i,
      'Your cluster sign-in failed or expired. Sign in again the way you usually do (such as `aws sso login`, `az login`, or `gcloud auth login`), then try again.',
    ],
    [
      /forbidden/i,
      'Your account may not do this in this namespace. Ask for permission to list pods and read pods/log, or change the namespace.',
    ],
    [
      /current-context is not set|no configuration has been provided|context .* does not exist|localhost:8080/i,
      'kubectl has no context to use. Choose one with `kubectl config use-context <name>`, then try again.',
    ],
    [
      /unable to connect to the server|connection refused|no such host|i\/o timeout|handshake timeout|deadline exceeded|no route to host|network is unreachable/i,
      'The cluster did not answer. Check your VPN and that the cluster is running (`kubectl cluster-info`), then try again.',
    ],
  ],
};

/** What went wrong and what to do next, for a listing command that failed. */
export function toolProblem(tool: ContainerTool, failure: ToolFailure): string {
  const known = RULES[tool].find(([pattern]) => pattern.test(failure.stderr));
  if (known) return known[1];
  const check = tool === 'docker' ? '`docker ps`' : '`kubectl get pods`';
  if (failure.timedOut) return `${tool} did not answer in time. Run ${check} in a terminal to see why it is slow.`;
  if (failure.tooMuch)
    return tool === 'kubectl'
      ? 'This namespace has more pods than Logline can list. Change to a namespace with fewer.'
      : 'docker listed more than Logline can read. Stop containers you do not need, then try again.';
  const said = failure.stderr
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, 200);
  return `${said || `${tool} exited with code ${failure.exitCode ?? 'unknown'}`}. Run ${check} in a terminal to see more.`;
}
