import { parseArgs } from 'node:util';

export const USAGE = `Usage: <command> 2>&1 | logline [options]

Sends what a command prints to the Logs panel of the editor window that has
this folder open, and prints it unchanged.

Options:
  --name <name>    What to call the source (default: the folder's name)
  --folder <path>  Use the window that has this folder open (default: the current folder)
  --help           Show this help
  --version        Show the version

Example:
  npm run dev 2>&1 | logline --name api
`;

export interface CliArguments {
  name?: string;
  folder?: string;
  help: boolean;
  version: boolean;
}

/** The options given, or what is wrong with them. */
export function readArguments(argv: string[]): CliArguments | { error: string } {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        name: { type: 'string' },
        folder: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
    if (values.folder === '') return { error: '--folder needs a path.' };
    return { ...values, help: values.help === true, version: values.version === true };
  } catch (error) {
    return { error: (error as Error).message.split('\n')[0] };
  }
}
