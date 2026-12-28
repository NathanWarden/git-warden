import { createConnection } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';

/** What the `git-warden` command asks the app to show. The app sends the outcome to the `reply` socket. */
export interface OpenRequest { path: string; branch?: string; reply: string }
export type OpenReply = { path: string } | { error: string };

/** How long the command waits. Coding agents commonly allow two minutes, so stop sooner and say why. */
export const waitSeconds = 100;

const flag = '--open-request=';

export const usage = `Usage: git-warden [folder] [--branch <name>]

Opens a repository or worktree in Git Warden and waits until it is shown.

  folder               A folder in the repository. Defaults to the current folder.
  -b, --branch <name>  Open the worktree that has this branch checked out.
                       If there is none, switch the folder to the branch.
  -h, --help           Show this help.

Git Warden starts if it isn't running. It may ask you to trust a new repository
or worktree, and it waits for open dialogs to close. The command stops waiting
after ${waitSeconds} seconds, but Git Warden still finishes the request.

Exit codes:
  0  Opened. Prints the folder.
  1  Failed. Prints the reason to standard error.
  2  Still waiting after ${waitSeconds} seconds.

Examples:
  git-warden
  git-warden --branch feature/login
  git-warden ~/Projects/atlas -b winter`;

/** Reads the command line. Returns undefined when the user asked for help. */
export function parseCommand(args: string[], cwd: string): Omit<OpenRequest, 'reply'> | undefined {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    branch: { type: 'string', short: 'b' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return;
  if (positionals.length > 1) throw new Error('Enter one folder.');
  if (values.branch !== undefined && !values.branch.trim()) throw new Error('Enter a branch name.');
  return { path: resolve(cwd, positionals[0] ?? '.'), branch: values.branch };
}

/** Packs a request into one argument, so Chromium's own command-line parsing leaves it alone. */
export const requestArgument = (request: OpenRequest) => flag + encodeURIComponent(JSON.stringify(request));

export function readRequest(argv: string[]): OpenRequest | undefined {
  const argument = argv.find(item => item.startsWith(flag));
  if (!argument) return;
  try {
    const { path, branch, reply } = JSON.parse(decodeURIComponent(argument.slice(flag.length)));
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || typeof reply !== 'string' ||
      (branch !== undefined && typeof branch !== 'string')) return;
    return { path, branch, reply };
  } catch { return; }
}

export function sendReply(request: OpenRequest, reply: OpenReply) {
  const socket = createConnection(request.reply);
  // The command may have stopped waiting.
  socket.on('error', () => socket.destroy());
  socket.end(JSON.stringify(reply));
}
