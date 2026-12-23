import * as vscode from 'vscode';

/**
 * Run a command that signs in, such as `aws sso login`, in a terminal the person can see and answer.
 * @returns Whether it ended well.
 */
export async function runSignIn(command: string, args: string[]): Promise<boolean> {
  const task = new vscode.Task(
    { type: 'logline-sign-in' },
    vscode.TaskScope.Workspace,
    `Sign in with ${command}`,
    'Logline',
    // A process rather than a shell line, so a profile's name is one argument whatever it holds.
    new vscode.ProcessExecution(command, args),
  );
  let execution: vscode.TaskExecution | undefined;
  return new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      for (const listener of listeners) listener.dispose();
      resolve(ok);
    };
    const listeners = [
      vscode.tasks.onDidEndTaskProcess((event) => {
        if (event.execution === execution) done(event.exitCode === 0);
      }),
      // A command that could not be started ends without a process; one that ran says so first.
      vscode.tasks.onDidEndTask((event) => {
        if (event.execution === execution) setTimeout(() => done(false), 1000);
      }),
    ];
    vscode.tasks.executeTask(task).then(
      (started) => (execution = started),
      () => {
        void vscode.window.showErrorMessage(`Could not run ${command}. Is it installed?`);
        done(false);
      },
    );
  });
}
