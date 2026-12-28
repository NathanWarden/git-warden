import { createConnection } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';

/** What the `git-warden` command or a `git-warden://` link asks the app to show. The app sends the outcome to `reply`. */
export interface OpenRequest {
  path: string; branch?: string;
  /** The socket of the waiting command. A link has none. */
  reply?: string;
  /** Show the branch review, compared with `base` and scrolled to `line` of `file`. */
  base?: string; file?: string; line?: number;
}
export type OpenReply = { path: string } | { error: string };

/** How long the command waits. Coding agents commonly allow two minutes, so stop sooner and say why. */
export const waitSeconds = 100;

const flag = '--open-request=';

export const usage = `Usage: git-warden [folder] [--branch <name>] [--file <path>[:<line>]] [--base <branch>]

Opens a repository or worktree in Git Warden and waits until it is shown.

  folder               A folder in the repository. Defaults to the current folder.
  -b, --branch <name>  Open the worktree that has this branch checked out.
                       If there is none, switch the folder to the branch.
                       Defaults to the branch that is checked out.
  -f, --file <path>    Show the file in the Branch tab, which combines every
                       commit on the branch. Use a path from the repository root
                       or an absolute path. Add :<line> to go to a line.
  -l, --line <number>  Go to this line of --file, counted in the branch's latest
                       commit. Unchanged lines are shown too.
      --base <branch>  Open the Branch tab compared with this branch. A plain name
                       prefers the remote's copy. Git Warden remembers the choice
                       for the branch. Defaults to the main branch.
      --link           Print a git-warden:// link to the same place instead of
                       opening it. The link opens Git Warden when clicked. It only
                       works in repositories you have trusted, and it asks before
                       switching a branch. The file and line are not checked.
  -h, --help           Show this help.

Git Warden starts if it isn't running. It may ask you to trust a new repository
or worktree, unless it is inside the folder of a repository you have trusted.
It also waits for open dialogs to close. The command stops waiting after
${waitSeconds} seconds, but Git Warden still finishes the request.

Exit codes:
  0  Opened. Prints the folder, or the link with --link.
  1  Failed. Prints the reason to standard error.
  2  Still waiting after ${waitSeconds} seconds.

Examples:
  git-warden
  git-warden --branch feature/login
  git-warden ~/Projects/atlas -b winter
  git-warden -b feature/login --file src/login.ts:42
  git-warden -b hotfix --base release/2.0
  git-warden -b feature/login --file src/login.ts:42 --link`;

/** Reads the command line. Returns undefined when the user asked for help. */
export function parseCommand(args: string[], cwd: string): Omit<OpenRequest, 'reply'> & { link: boolean } | undefined {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    branch: { type: 'string', short: 'b' }, base: { type: 'string' }, file: { type: 'string', short: 'f' },
    line: { type: 'string', short: 'l' }, link: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return;
  if (positionals.length > 1) throw new Error('Enter one folder.');
  if (values.branch !== undefined && !values.branch.trim()) throw new Error('Enter a branch name.');
  if (values.base !== undefined && !values.base.trim()) throw new Error('Enter a base branch.');
  // Reviews usually write a place as file:line, sometimes with a column.
  const place = values.line === undefined ? /^(.+?):(\d+)(?::\d+)?$/.exec(values.file ?? '') : null;
  const file = place ? place[1] : values.file;
  const number = place ? place[2] : values.line;
  if (file !== undefined && !file.trim()) throw new Error('Enter a file.');
  if (number !== undefined && file === undefined) throw new Error('Enter the --file that the line is in.');
  if (number !== undefined && !/^[1-9]\d{0,8}$/.test(number)) throw new Error('Enter a line number of 1 or more.');
  return { path: resolve(cwd, positionals[0] ?? '.'), branch: values.branch, base: values.base, file,
    line: number === undefined ? undefined : Number(number), link: values.link === true };
}

/** Packs a request into one argument, so Chromium's own command-line parsing leaves it alone. */
export const requestArgument = (request: OpenRequest & { reply: string }) => flag + encodeURIComponent(JSON.stringify(request));

export const scheme = 'git-warden';
const linkFields = ['path', 'branch', 'base', 'file', 'line'] as const;

export function requestLink(request: Omit<OpenRequest, 'reply'>): string {
  // Parentheses and quotes would end a Markdown link early.
  const escape = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());
  return scheme + '://open?' + linkFields.flatMap(name => request[name] === undefined ? [] : [name + '=' + escape(String(request[name]))]).join('&');
}

/** Reads a link. Any web page can hold one, so the app must treat the result as untrusted. */
export function readLink(value: string): OpenRequest | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== scheme + ':' || url.hostname !== 'open') return;
    // URLSearchParams would turn a plus sign in a file name into a space.
    const fields = Object.fromEntries(url.search.slice(1).split('&').map(item => {
      const [name, ...rest] = item.split('=');
      return [name, decodeURIComponent(rest.join('='))];
    }));
    const { path, branch, base, file, line } = fields;
    if (!path || !isAbsolute(path) || Object.values(fields).some(item => item.includes('\0'))) return;
    if (line !== undefined && (!/^[1-9]\d{0,8}$/.test(line) || !file)) return;
    return { path, branch: branch || undefined, base: base || undefined, file: file || undefined, line: line === undefined ? undefined : Number(line) };
  } catch { return; }
}

export function readRequest(argv: string[]): OpenRequest | undefined {
  const argument = argv.find(item => item.startsWith(flag));
  if (!argument) {
    // Windows and Linux pass a clicked link as an argument.
    const link = argv.find(item => item.startsWith(scheme + '://'));
    return link === undefined ? undefined : readLink(link);
  }
  try {
    const { path, branch, base, file, line, reply } = JSON.parse(decodeURIComponent(argument.slice(flag.length)));
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || typeof reply !== 'string' ||
      [branch, base, file].some(value => value !== undefined && typeof value !== 'string') ||
      (line !== undefined && !Number.isSafeInteger(line))) return;
    return { path, branch, base, file, line, reply };
  } catch { return; }
}

export function sendReply(request: OpenRequest, reply: OpenReply) {
  if (!request.reply) return;
  const socket = createConnection(request.reply);
  // The command may have stopped waiting.
  socket.on('error', () => socket.destroy());
  socket.end(JSON.stringify(reply));
}
