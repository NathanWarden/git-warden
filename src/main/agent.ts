import { execFile, spawn } from 'node:child_process';
import { access, constants, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { reviewBranch } from './branch';
import { cleanUp } from './cleanup';
import type { CleanupHost } from './cleanup';
import { redact } from './git';
import type { Worktree } from './git';
import type { AgentAction, AgentCommand, AgentContext, AgentInputs, AgentRequirement, AgentResult, AgentStep, Snapshot } from '../shared';
import { agentBlocker, agentInputs } from '../shared';
export { conflictRegions } from '../shared';

const resolvePrompt = `Git stopped a {operation} into {branch} with conflicts in these files:
{conflictedFiles}

Resolve every conflict in those files so the result keeps the intent of both sides. Remove all conflict markers. \
Edit other files only when the result would not build without it. Do not stage, commit, abort or run any other Git \
command that changes the repository: the user reviews and stages each file. Finish with a short summary of how you \
resolved each file.`;

const mergePrompt = `Git stopped a {operation} into {branch} with conflicts in these files:
{conflictedFiles}

Resolve every conflict in those files so the result keeps the intent of both sides. Remove all conflict markers. If a \
listed file has no markers because one side deleted it, delete it or keep it, whichever fits the changes. Edit other \
tracked files only when the result would not build without it, and do not create files. Do not stage, commit, abort or run \
any other Git command that changes the repository: Git Warden commits the merge when you finish. If you cannot tell how to \
resolve a conflict, leave its markers in place so the user can decide. Finish with a short summary of how you resolved \
each file.`;

const commitPrompt = `Write a commit message for the staged changes below. Match the style of these recent commit subjects:
{recentCommits}

Reply with only the commit message: a summary line of at most 72 characters, then, if it helps, a blank line and a \
short body. Do not use code fences or add any commentary.

Staged changes:
{stagedDiff}`;

const explainPrompt = `Explain what this change to {file} does and why it might have been made. Point out any bugs or \
risks you notice. Keep it brief: a few sentences or a short list.

{hunk}`;

const conflictPrompt = `Git stopped a {operation} with a conflict in {file}. Explain what each side changed and why they \
conflict, then suggest how to combine them. Do not edit any files. Keep it brief.

{hunk}`;

const revisePrompt = `In {file}, change the code shown in this hunk (around lines {hunkLines} of the current file) as follows:
{input}

The hunk, as a diff of the current file:
{hunk}

Edit only {file}, and keep your changes inside or right next to those lines. Do not stage, commit or run any Git \
command that changes the repository. Finish with one sentence describing what you changed.`;

const branchPrompt = `Summarize what this branch changes compared with {branchBase}, for someone who does not write code.

Say what will be different for the people who use or run this project, and why it matters if the commits make that \
clear. Use everyday words. Leave out file names, function names and technical terms, or explain a term if you cannot \
avoid it. If nothing changes for users, say so and describe the benefit in one plain sentence. Describe only what the \
commits and diff show, and do not guess at reasons.

Reply with only the summary: one sentence with the main point, then, if it helps, up to four short lines that each start \
with "- ". Use plain text without headings, bold or code formatting. Do not edit any files.

Commits, oldest first:
{branchCommits}

All changes on the branch:
{branchDiff}`;

const cleanupPrompt = `Decide which of these Git branches were already merged into {cleanupBase}. Git found commits on them that \
are not in {cleanupBase}, but a squash merge or a rebase with later edits can hide a merge.

Compare each branch with the history of {cleanupBase}. Look for a commit there that carries the same work, and check the \
diffs with read-only commands such as git log, git show and git diff. A similar subject or a deleted remote branch is a \
hint, not proof. If any of the branch's work is missing from {cleanupBase}, or you are unsure, leave the branch out. Do not \
edit files, delete anything or run any command that changes the repository: the user confirms each deletion.

Reply with only a JSON array, with no code fences or commentary, that lists the merged branches:
[{"branch": "exact/name", "reason": "One short sentence naming the commit that has its work"}]
Reply with [] if none were merged.

Branches:
{cleanupBranches}

Latest commits on {cleanupBase}, newest first:
{cleanupCommits}`;

const blastPrompt = `Estimate the blast radius of this change: {scope}.

Changed files:
{changedFiles}

Find the code outside these changes that depends on what changed: callers, importers, subclasses, configuration, \
build scripts, tests and anything else that could behave differently because of it. Read the repository to check. Do \
not edit any files or run any command that changes the repository.

Then rate the risk that the change breaks something, from 0 (almost no chance) to 100 (very likely to break something \
important). Weigh how many places depend on it, how central they are, whether behavior changes or only text, data or \
formatting, and how well tests cover it.

Reply with only a JSON object, with no code fences or commentary, in this form:
{"risk": 0, "summary": "One or two sentences.", "reasons": ["A short reason"], \
"dependents": [{"path": "path/from/the/repository/root", "reason": "Why it is affected"}]}

List at most 200 dependents, most affected first, and leave out the changed files themselves.

The change:
{diff}`;

/** The contents of a new actions file. */
export const defaultCatalog: { agents: Record<string, AgentCommand>; actions: AgentAction[] } = {
  agents: {
    claude: { name: 'Claude Code', edit: 'claude -p --permission-mode acceptEdits', read: 'claude -p' },
    codex: { name: 'Codex', edit: 'codex exec --sandbox workspace-write -', read: 'codex exec --sandbox read-only -' },
  },
  actions: [
    {
      name: 'Update from main',
      description: 'Fetch the main branch and merge it into this branch. The agent resolves any conflicts and the merge is committed.',
      contexts: ['menu'],
      requires: ['clean', 'noOperation', 'remote'],
      steps: [
        { git: ['fetch', '{remote}', '{base}'] },
        { git: ['merge', '--no-edit', '{remote}/{base}'], conflicts: 'allow' },
        { agent: mergePrompt, mode: 'edit', when: 'conflicts', commit: true },
      ],
    },
    {
      name: 'Resolve conflicts',
      description: 'Ask the agent to resolve the conflicted files. You review and stage each one.',
      contexts: ['menu', 'operation'],
      requires: ['conflicts'],
      steps: [{ agent: resolvePrompt, mode: 'edit' }],
    },
    {
      name: 'Draft commit message',
      description: 'Write a commit message for the staged changes.',
      contexts: ['menu', 'commit'],
      requires: ['staged'],
      steps: [{ agent: commitPrompt, mode: 'read', output: 'commitMessage' }],
    },
    {
      name: 'Explain hunk',
      description: 'Ask the agent what this change does and whether anything looks wrong.',
      contexts: ['hunk'],
      steps: [{ agent: explainPrompt, mode: 'read' }],
    },
    {
      name: 'Explain conflict',
      description: 'Ask the agent what each side changed and how to combine them.',
      contexts: ['conflict'],
      steps: [{ agent: conflictPrompt, mode: 'read' }],
    },
    {
      name: 'Revise hunk',
      description: 'Describe a change and let the agent edit these lines. Shown on unstaged hunks.',
      contexts: ['hunk'],
      input: 'What should change in this hunk?',
      steps: [{ agent: revisePrompt, mode: 'edit' }],
    },
    {
      name: 'Summarize branch',
      description: 'Ask the agent for a short, plain-language summary of what this branch changes.',
      contexts: ['menu', 'branch'],
      steps: [{ agent: branchPrompt, mode: 'read' }],
    },
    {
      name: 'Clean up merged branches',
      description: 'Find local branches already merged into the main branch, then choose which to delete with their worktrees.',
      contexts: ['menu'],
      requires: ['noOperation', 'remote'],
      steps: [
        { git: ['fetch', '--prune', '{remote}'] },
        { agent: cleanupPrompt, mode: 'read', output: 'cleanup' },
      ],
    },
    {
      name: 'Blast radius',
      description: 'Ask the agent what depends on a change and how risky it is. Runs from the Blast radius tab.',
      contexts: ['blast'],
      steps: [{ agent: blastPrompt, mode: 'read', output: 'blastRadius' }],
    },
  ],
};

/** Earlier versions of built-in actions. A file that still has one unedited gets the current version. */
const replacedDefaults: AgentAction[] = [{
  name: 'Update from main',
  description: 'Fetch the main branch, merge it into this branch, and let the agent resolve any conflicts.',
  contexts: ['menu'],
  requires: ['clean', 'noOperation', 'remote'],
  steps: [
    { git: ['fetch', '{remote}', '{base}'] },
    { git: ['merge', '--no-edit', '{remote}/{base}'], conflicts: 'allow' },
    { agent: resolvePrompt, mode: 'edit', when: 'conflicts' },
  ],
}];

/**
 * Updates built-in actions the user has not edited and adds ones that are new since the file was written. `offered` lists the built-in actions the user has
 * already had, so an action they removed is not added again. Returns the new file text, or undefined if nothing changed.
 */
export function addNewDefaults(text: string, offered: string[]): { text?: string; added: string[] } {
  const data = JSON.parse(text);
  if (!isObject(data) || !Array.isArray(data.actions)) return { added: [] };
  const present = new Set(data.actions.map(action => isObject(action) ? action.name : undefined));
  const missing = defaultCatalog.actions.filter(action => !offered.includes(action.name) && !present.has(action.name));
  let updated = false;
  data.actions = data.actions.map(action => {
    if (!replacedDefaults.some(old => isDeepStrictEqual(old, action))) return action;
    updated = true;
    return defaultCatalog.actions.find(item => item.name === action.name);
  });
  if (!missing.length && !updated) return { added: [] };
  (data.actions as unknown[]).push(...missing);
  return { text: JSON.stringify(data, null, 2) + '\n', added: missing.map(action => action.name) };
}

const contexts: AgentContext[] = ['menu', 'operation', 'commit', 'hunk', 'conflict', 'branch', 'blast'];
const requirements: AgentRequirement[] = ['clean', 'staged', 'conflicts', 'noOperation', 'remote'];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

function readStep(value: unknown, where: string): AgentStep {
  if (!isObject(value)) throw new Error(`${where} must be an object.`);
  if ('git' in value) {
    if (!Array.isArray(value.git) || !value.git.length || !value.git.every(arg => typeof arg === 'string')) {
      throw new Error(`${where}: "git" must be a list of arguments.`);
    }
    if (value.conflicts !== undefined && value.conflicts !== 'allow') throw new Error(`${where}: "conflicts" can only be "allow".`);
    return { git: value.git, conflicts: value.conflicts };
  }
  if (!isText(value.agent)) throw new Error(`${where} needs "git" arguments or an "agent" prompt.`);
  const { mode = 'edit', when = 'always', output = 'log' } = value;
  if (mode !== 'edit' && mode !== 'read') throw new Error(`${where}: "mode" must be "edit" or "read".`);
  if (when !== 'always' && when !== 'conflicts') throw new Error(`${where}: "when" must be "always" or "conflicts".`);
  if (output !== 'log' && output !== 'commitMessage' && output !== 'blastRadius' && output !== 'cleanup') {
    throw new Error(`${where}: "output" must be "log", "commitMessage", "blastRadius" or "cleanup".`);
  }
  if (output === 'cleanup' && mode !== 'read') throw new Error(`${where}: "cleanup" output needs "mode" to be "read".`);
  const { commit } = value;
  if (commit !== undefined && typeof commit !== 'boolean') throw new Error(`${where}: "commit" must be true or false.`);
  if (commit && (mode !== 'edit' || when !== 'conflicts')) {
    throw new Error(`${where}: "commit" needs "mode" to be "edit" and "when" to be "conflicts".`);
  }
  return { agent: value.agent, mode, when, output, ...(commit ? { commit } : {}) };
}

/** Reads an actions file. Throws an error that names the first problem. */
export function parseCatalog(text: string): { agents: Record<string, AgentCommand>; actions: AgentAction[] } {
  let data: unknown;
  try { data = JSON.parse(text); }
  catch (error) { throw new Error('The actions file is not valid JSON. ' + (error as Error).message); }
  if (!isObject(data)) throw new Error('The actions file must contain an object.');
  const agents: Record<string, AgentCommand> = {};
  for (const [id, value] of Object.entries(isObject(data.agents) ? data.agents : {})) {
    if (!isObject(value) || !isText(value.edit) || !isText(value.read)) {
      throw new Error(`Agent "${id}" needs "edit" and "read" commands.`);
    }
    agents[id] = { name: isText(value.name) ? value.name : id, edit: value.edit, read: value.read };
  }
  if (!Object.keys(agents).length) throw new Error('The actions file must list at least one agent.');
  if (!Array.isArray(data.actions)) throw new Error('The actions file needs an "actions" list.');
  const names = new Set<string>();
  const actions = data.actions.map((value, index): AgentAction => {
    if (!isObject(value) || !isText(value.name)) throw new Error(`Action ${index + 1} needs a "name".`);
    const where = `Action "${value.name}"`;
    if (names.has(value.name)) throw new Error(`${where} is listed twice.`);
    names.add(value.name);
    const places = value.contexts ?? ['menu'];
    if (!Array.isArray(places) || !places.every(place => contexts.includes(place))) {
      throw new Error(`${where}: "contexts" can contain ${contexts.map(item => `"${item}"`).join(', ')}.`);
    }
    const requires = value.requires ?? [];
    if (!Array.isArray(requires) || !requires.every(item => requirements.includes(item))) {
      throw new Error(`${where}: "requires" can contain ${requirements.map(item => `"${item}"`).join(', ')}.`);
    }
    const variables = value.variables ?? {};
    if (!isObject(variables) || !Object.values(variables).every(item => typeof item === 'string')) {
      throw new Error(`${where}: "variables" must map names to text.`);
    }
    if (value.input !== undefined && !isText(value.input)) throw new Error(`${where}: "input" must be a question.`);
    if (!Array.isArray(value.steps) || !value.steps.length) throw new Error(`${where} needs at least one step.`);
    return {
      name: value.name, description: typeof value.description === 'string' ? value.description : undefined,
      input: value.input as string | undefined,
      contexts: places, requires, variables: variables as Record<string, string>,
      steps: value.steps.map((step, number) => readStep(step, `${where}, step ${number + 1}`)),
    };
  });
  return { agents, actions };
}

const variable = /\{([A-Za-z]+)\}/g;
/** Values the Blast radius tab passes: what was measured, the changed files and the diff. */
export const blastVariables = ['scope', 'changedFiles', 'diff'] as const;
const known = new Set(['branch', 'base', 'remote', 'upstream', 'operation', 'conflictedFiles', 'stagedDiff', 'recentCommits', 'repoName',
  'branchBase', 'branchCommits', 'branchDiff', ...blastVariables, ...agentInputs]);

/** Replaces known `{name}` variables in one pass, so values are never expanded again. Unknown names stay as written. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(variable, (all, name: string) => Object.hasOwn(values, name) ? values[name] : all);
}

const diffLimit = 120_000;
const commitsLimit = 20_000;

/** Reads a diff with its file summary first, shortened to fit in a prompt. */
async function promptDiff(tree: Worktree, args: string[]): Promise<string> {
  const diff = (await tree.run(['diff', ...args, '--no-color', '--no-ext-diff', '--no-textconv', '--stat', '--patch'],
    { limit: 4 * 1024 * 1024 }).catch(() => tree.run(['diff', ...args, '--stat']))).toString('utf8');
  return diff.length > diffLimit ? diff.slice(0, diffLimit) + '\n[Diff shortened to fit. Use the summary above for the rest.]' : diff;
}

async function variables(tree: Worktree, action: AgentAction, templates: string[], inputs: AgentInputs,
  values: Record<string, string> = {}): Promise<Record<string, string>> {
  const fixed: Record<string, string> = { ...action.variables, ...values };
  for (const name of agentInputs) if (typeof inputs[name] === 'string') fixed[name] = inputs[name];
  const wanted = new Set(templates.flatMap(text => [...text.matchAll(variable)].map(match => match[1]))
    .filter(name => known.has(name) || Object.hasOwn(fixed, name)));
  const cache = new Map<string, Promise<string>>();
  const line = (data: Buffer) => data.toString('utf8').trim();
  const remoteNames = async () => line(await tree.run(['remote'])).split('\n').filter(Boolean);
  if (inputs.remote !== undefined && !(await remoteNames()).includes(inputs.remote)) throw new Error('Choose a configured remote.');
  const status = () => tree.status();
  let compared: Promise<{ base: string; range: [string, string] }> | undefined;
  /** The commits the Branch tab shows: everything on the branch since it split from its base. */
  const branchRange = () => compared ??= (async () => {
    const { branch, base, commits, onMain, review } = await reviewBranch(tree, { base: inputs.baseRef, remote: inputs.remote });
    if (!commits) {
      throw new Error(onMain ? `${branch} is the main branch, so there is nothing to compare. Switch to another branch first.`
        : `${branch} has no commits that aren’t on ${base.name}.`);
    }
    return { base: base.name, range: [review.comparison.base!, review.comparison.target] };
  })();
  const get = (name: string): Promise<string> => {
    if (Object.hasOwn(fixed, name)) return Promise.resolve(fixed[name]);
    let value = cache.get(name);
    if (!value) { value = compute(name); cache.set(name, value); }
    return value;
  };
  const compute = async (name: string): Promise<string> => {
    switch (name) {
      case 'repoName': return tree.repo.name;
      case 'branch': {
        const { branch } = await status();
        if (!branch || branch === '(detached)') throw new Error('Switch to a branch first.');
        return branch;
      }
      case 'upstream': {
        const { upstream } = await status();
        if (!upstream) throw new Error('Set an upstream branch first.');
        return upstream;
      }
      case 'remote': {
        const remotes = await remoteNames();
        const tracked = line(await tree.run(['config', '--get', `branch.${await get('branch')}.remote`], { allowed: [1] }));
        const remote = remotes.find(item => item === tracked) ?? remotes.find(item => item === 'origin') ?? remotes[0];
        if (!remote) throw new Error('Add a remote first.');
        return remote;
      }
      case 'base': {
        const remote = await get('remote');
        const head = line(await tree.run(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], { allowed: [1, 128] }));
        if (head.startsWith(remote + '/')) return head.slice(remote.length + 1);
        const refs = line(await tree.run(['for-each-ref', '--format=%(refname)', `refs/remotes/${remote}/`, 'refs/heads/'])).split('\n');
        const candidates = ['main', 'master', 'trunk', 'develop'];
        const fetched = candidates.find(item => refs.includes(`refs/remotes/${remote}/${item}`));
        if (fetched) return fetched;
        if (inputs.remote !== undefined) {
          // A chosen remote may never have been fetched, and its main branch can differ from the local one.
          const listed = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(line(await tree.run(['ls-remote', '--symref', '--', remote, 'HEAD'])));
          if (listed) return listed[1];
        }
        const local = candidates.find(item => refs.includes(`refs/heads/${item}`));
        if (local) return local;
        throw new Error(`Could not find the main branch of ${remote}. Add "variables": { "base": "<branch>" } to the action.`);
      }
      case 'operation': return (await tree.operation())?.kind ?? 'merge';
      case 'conflictedFiles': {
        const files = (await status()).changes.filter(item => item.area === 'conflict').map(item => '- ' + item.path);
        return files.join('\n') || '(none)';
      }
      case 'stagedDiff': return promptDiff(tree, ['--cached']);
      case 'branchBase': return (await branchRange()).base;
      case 'branchDiff': return promptDiff(tree, (await branchRange()).range);
      case 'branchCommits': {
        const log = line(await tree.run(['log', '--reverse', '--no-merges', '-n', '200', '--format=- %s%n%w(0,2,2)%b%w(0,0,0)',
          (await branchRange()).range.join('..')])).replace(/\n\s*\n/g, '\n');
        return (log.length > commitsLimit ? log.slice(0, commitsLimit) + '\n[Commit list shortened to fit.]' : log) || '(only merges)';
      }
      case 'file': case 'hunk': case 'hunkLines': throw new Error('Start this action from a diff hunk or a conflicted file.');
      case 'baseRef': throw new Error('Choose a branch under Compared with in the Branch tab first.');
      case 'input': throw new Error('This action needs your instructions. Add an "input" question to it.');
      case 'scope': case 'changedFiles': case 'diff': throw new Error('Start this action from the Blast radius tab.');
      case 'recentCommits': return line(await tree.run(['log', '-n', '10', '--format=%s'], { allowed: [128] })) || '(no commits yet)';
    }
    throw new Error(`Unknown variable {${name}}.`);
  };
  const entries = await Promise.all([...wanted].map(async name => [name, await get(name)] as const));
  return Object.fromEntries(entries);
}

/** Removes code fences and commentary that agents sometimes add around a commit message. */
export function cleanMessage(text: string): string {
  const fenced = /```[a-z]*\n([\s\S]*?)\n```/.exec(text);
  return (fenced ? fenced[1] : text).replace(/\r\n/g, '\n').trim();
}

const markers = /^(?:<{7}|>{7})(?: |$)|^={7}$/m;

/** The PATH of the user's login shell, which a desktop app does not inherit on macOS or Linux. */
let loginPathRequest: Promise<string | undefined> | undefined;
export function loginPath(): Promise<string | undefined> {
  if (process.platform === 'win32') return Promise.resolve(undefined);
  return loginPathRequest ??= new Promise(resolve => {
    const marker = '__WARDEN_PATH__';
    const child = execFile(process.env.SHELL || '/bin/sh', ['-ilc', `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`],
      { timeout: 8000, encoding: 'utf8' }, (_error, stdout) => resolve(new RegExp(marker + '(.*)' + marker).exec(stdout ?? '')?.[1]));
    child.stdin?.end();
  });
}

/** The program a command starts, skipping leading `NAME=value` assignments and removing quotes. */
export function commandProgram(command: string): string | undefined {
  const words = command.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const word = words.find(item => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(item));
  return word?.replace(/^(["'])(.*)\1$/, '$2');
}

/** Whether the program a command starts can be found with the given environment's PATH. */
export function commandInstalled(command: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const program = commandProgram(command);
  if (!program) return Promise.resolve(false);
  if (/[\\/]/.test(program)) return access(program, process.platform === 'win32' ? constants.F_OK : constants.X_OK).then(() => true, () => false);
  return new Promise(resolve => {
    const [file, args] = process.platform === 'win32'
      ? ['where', [program]] : ['/bin/sh', ['-c', 'command -v "$1" >/dev/null', 'sh', program]];
    execFile(file, args, { env, timeout: 5000, windowsHide: true }, error => resolve(!error));
  });
}

/**
 * Checks which agents are installed and picks the one to run: the preferred agent when the file still lists it,
 * otherwise the first installed agent, otherwise the first agent listed.
 */
export async function pickAgent(agents: Record<string, AgentCommand>, preferred: string | undefined, env: NodeJS.ProcessEnv) {
  const ids = Object.keys(agents);
  const installed = Object.fromEntries(await Promise.all(ids.map(async id =>
    [id, (await Promise.all([agents[id].edit, agents[id].read].map(command => commandInstalled(command, env)))).some(Boolean)] as const)));
  const chosen = preferred !== undefined && ids.includes(preferred);
  const agent = chosen ? preferred : ids.find(id => installed[id]) ?? ids[0];
  return { agent, chosen, installed };
}

export function agentEnvironment(path?: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX)|ELECTRON_RUN_AS_NODE$)/.test(key)) delete env[key];
  }
  if (path) env.PATH = [path, env.PATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
  return env;
}

function startAgent(command: string, prompt: string, cwd: string, env: NodeJS.ProcessEnv,
  output: (text: string) => void, signal: AbortSignal): Promise<string> {
  return new Promise((accept, reject) => {
    // Cancellation can arrive while Git is preparing the prompt, before we attach the listener.
    signal.throwIfAborted();
    const windows = process.platform === 'win32';
    const child = windows
      ? spawn(command, { cwd, env, shell: true, windowsHide: true })
      : spawn('/bin/sh', ['-c', command], { cwd, env, detached: true });
    let stdout = '', stderr = '';
    const stop = () => {
      if (!child.pid || child.exitCode !== null) return;
      if (windows) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
      else try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
    };
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < 1024 * 1024) stdout += chunk;
      output(redact(chunk));
    });
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
      output(redact(chunk));
    });
    child.stdin.on('error', () => { /* The agent may exit before reading the whole prompt. */ });
    child.stdin.end(prompt);
    child.on('error', error => {
      signal.removeEventListener('abort', stop);
      reject(new Error(`Could not start the agent: ${error.message}`));
    });
    child.on('close', code => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(new Error('Canceled.'));
      else if (code === 0) accept(stdout);
      else if (code === 127 || (windows && code === 1 && /is not recognized/.test(stderr))) {
        reject(new Error(`The agent command was not found: ${command.split(' ')[0]}. Install it or change the command in the actions file.`));
      } else reject(new Error(`The agent stopped with exit code ${code ?? 'unknown'}.` + (stderr.trim() ? '\n' + redact(stderr.trim().split('\n').slice(-6).join('\n')) : '')));
    });
  });
}

export interface AgentRun {
  grouped?: boolean;
  tree: Worktree; action: AgentAction; agent: AgentCommand; env: NodeJS.ProcessEnv; signal: AbortSignal; inputs?: AgentInputs;
  /** Values for template variables that the app computed, such as the Blast radius diff. */
  values?: Record<string, string>;
  /** Checks, confirms and removes worktrees for a step with `cleanup` output. */
  cleanup?: CleanupHost;
  emit(kind: 'step' | 'output', text: string): void;
  /** Runs Git commands while no other Git Warden operation changes the repository. */
  lock<T>(operation: () => Promise<T>): Promise<T>;
}

function commitGroups(reply: string, count: number) {
  const invalid = new Error('Expected a JSON array of commits with a message and each staged file number used exactly once.');
  let groups: unknown;
  try { groups = JSON.parse(cleanMessage(reply)); } catch { throw invalid; }
  if (!Array.isArray(groups)) throw invalid;
  const seen = new Set<number>();
  for (const group of groups) {
    if (typeof group?.message !== 'string' || !group.message.trim() || group.message.includes('\0') ||
        !Array.isArray(group.files) || !group.files.length) throw invalid;
    for (const id of group.files) {
      if (!Number.isInteger(id) || id < 1 || id > count || seen.has(id)) throw invalid;
      seen.add(id);
    }
  }
  if (seen.size !== count) throw invalid;
  return groups as { message: string; files: number[] }[];
}

async function groupedCommit(run: AgentRun, snapshot: Snapshot): Promise<AgentResult> {
  const { tree, action, agent, signal, emit } = run;
  const writer = action.steps.find(step => 'agent' in step && step.output === 'commitMessage');
  const files = snapshot.changes.filter(item => item.area === 'staged');
  if (!action.contexts.includes('commit') || !writer || !('agent' in writer) || snapshot.operation || files.length < 2) {
    throw new Error('Grouped commits need a commit message action and at least two staged files outside a Git operation.');
  }
  const stagedTree = async () => (await tree.run(['write-tree'])).toString().trim();
  const source = await stagedTree();
  const context = writer.agent === commitPrompt
    ? 'Match recent commit subjects:\n{recentCommits}\n\nStaged changes:\n{stagedDiff}' : writer.agent;
  const values = await variables(tree, action, [context], run.inputs ?? {});
  const prompt = `Group these staged files by logical change. Use separate commits only for independent changes.
Keep related files together. One commit is appropriate if all changes belong together.
Do not edit files or run Git commands that change the repository. Write a summary of at most 72 characters
and an optional body for each commit. Use the following context for message style and content.

${fill(context, values)}

Numbered staged files:
${files.map((file, i) => `${i + 1}. ${JSON.stringify(file.path)}`).join('\n')}

Override any earlier reply format. Return only a JSON array in commit order, for example
[{"message":"Update route and tests","files":[1,2]}]. Use each file number exactly once.`;
  emit('step', `${agent.name} · grouping staged files`);
  const reply = await startAgent(agent.read, prompt, tree.repo.path, run.env, text => emit('output', text), signal);
  const groups = commitGroups(reply, files.length);
  return run.lock(async () => {
    // Build each commit from staged blobs. The real index keeps the remaining files staged even if a hook fails.
    const folder = await mkdtemp(join(tmpdir(), 'warden-commits-'));
    const env = { GIT_INDEX_FILE: join(folder, 'index') };
    let head = snapshot.head;
    let completed = 0;
    try {
      for (const group of groups) {
        signal.throwIfAborted();
        const current = await tree.status();
        if (current.head !== head || current.branch !== snapshot.branch || await tree.operation() || await stagedTree() !== source) {
          throw new Error('The branch or staged changes changed. Review them and try again.');
        }
        const paths = group.files.flatMap(id => {
          const file = files[id - 1];
          return file.status === 'R' && file.oldPath ? [file.oldPath, file.path] : [file.path];
        });
        await tree.run(['read-tree', head ?? '--empty'], { env });
        await tree.run(['restore', '--staged', '--source=' + source, '--pathspec-from-file=-', '--pathspec-file-nul'],
          { env, input: paths.join('\0') + '\0' });
        signal.throwIfAborted();
        emit('step', `Commit ${completed + 1} of ${groups.length} · ${group.message.split('\n')[0]}`);
        await tree.run(['commit', '-m', group.message], { env });
        completed++;
        head = (await tree.run(['rev-parse', 'HEAD'])).toString().trim();
      }
      return { status: 'done', message: `Created ${completed} commit${completed === 1 ? '' : 's'}.`, undo: false };
    } catch (error) {
      const reason = signal.aborted ? 'Canceled.' : (error as Error).message;
      return { status: signal.aborted ? 'canceled' : 'failed', undo: false,
        message: completed ? `Created ${completed} of ${groups.length} commits. ${reason}` : reason };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
}

const conflictText = (tree: Worktree, path: string) => readFile(join(tree.repo.path, path), 'utf8').catch(() => undefined);
const countFiles = (count: number) => count === 1 ? '1 file' : `${count} files`;

/**
 * Notes the state of a stopped merge before the agent edits it. The returned function stages the agent's work and
 * commits the merge, or throws and leaves the merge open when a conflict still needs the user.
 */
async function prepareMergeCommit({ tree, signal, emit, lock }: AgentRun) {
  const position = async () => {
    const kind = (await tree.operation())?.kind;
    if (kind !== 'merge') return kind;
    return (await tree.run(['rev-parse', 'HEAD', 'MERGE_HEAD'])).toString();
  };
  const paths = (changes: Snapshot['changes'], area: string) => changes.filter(item => item.area === area).map(item => item.path);
  const start = await position();
  if (!start?.includes('\n')) throw new Error('Only a merge can be committed automatically.');
  const { changes } = await tree.status();
  const conflicts = paths(changes, 'conflict');
  const untracked = new Set(paths(changes, 'untracked'));
  // Git cannot mark conflicts in images and other binary files. It leaves this branch's version in place, so committing
  // one the agent did not touch would silently drop the incoming version.
  const sides = new Map<string, number>();
  for (const entry of (await tree.run(['ls-files', '--unmerged', '-z'])).toString().split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    if (!entry.slice(0, tab).endsWith(' 1')) sides.set(entry.slice(tab + 1), (sides.get(entry.slice(tab + 1)) ?? 0) + 1);
  }
  const unmarked = new Map<string, string | undefined>();
  for (const path of conflicts) {
    const text = await conflictText(tree, path);
    if (sides.get(path) === 2 && !markers.test(text ?? '')) unmarked.set(path, text);
  }
  return () => lock(async () => {
    signal.throwIfAborted();
    if (await position() !== start) throw new Error('The merge changed while the agent was working. Check the branch before you continue.');
    const unresolved: string[] = [];
    for (const path of conflicts) {
      const text = await conflictText(tree, path);
      if (markers.test(text ?? '') || (unmarked.has(path) && unmarked.get(path) === text)) unresolved.push(path);
    }
    if (unresolved.length) {
      throw new Error(`The merge was not committed. Resolve ${countFiles(unresolved.length)} yourself: ${unresolved.join(', ')}.`);
    }
    // Only tracked files are staged, so files the user or the agent left lying around stay out of the commit.
    await tree.run(['add', '--update', '--', '.']);
    signal.throwIfAborted();
    emit('step', 'git commit --no-edit');
    try {
      await tree.run(['commit', '--no-edit', '--cleanup=strip'], { progress: text => emit('output', text + '\n') });
    } catch (error) {
      throw new Error('The conflicts are resolved and staged, but the merge could not be committed. ' + (error as Error).message);
    }
    const created = paths((await tree.status()).changes, 'untracked').filter(path => !untracked.has(path));
    return `The agent resolved ${countFiles(conflicts.length)} and the merge was committed.` +
      (created.length ? ` New files were left out of the commit: ${created.join(', ')}.` : '');
  });
}

/** Runs each step of an action in order. `backup` is the commit to return to on Undo. */
export async function runAgentAction(run: AgentRun): Promise<AgentResult & { backup?: string; blastReply?: string }> {
  const { tree, action, agent, emit, signal } = run;
  let backup: string | undefined;
  let commitMessage: string | undefined;
  let answer: string | undefined;
  let blastReply: string | undefined;
  let edited = false;
  let committed: string | undefined;
  try {
    const snapshot = await tree.snapshot();
    const blocker = agentBlocker(action, snapshot);
    if (blocker) return { status: 'failed', message: blocker, undo: false };
    const changes = action.steps.some(step => 'git' in step || step.mode === 'edit');
    if (changes && action.requires?.includes('clean') && snapshot.head) backup = snapshot.head;
    if (action.input && !run.inputs?.input?.trim()) return { status: 'failed', message: 'Describe what the agent should do.', undo: false };
    if (run.grouped) return await groupedCommit(run, snapshot);
    const values = await variables(tree, action, action.steps.flatMap(step => 'git' in step ? step.git : [step.agent]),
      run.inputs ?? {}, run.values);
    for (const step of action.steps) {
      if (signal.aborted) throw new Error('Canceled.');
      if ('git' in step) {
        const args = step.git.map(arg => fill(arg, values));
        emit('step', 'git ' + args.join(' '));
        try {
          await run.lock(() => tree.run(args, { progress: text => emit('output', text + '\n') }));
        } catch (error) {
          const conflicted = step.conflicts === 'allow' && await tree.operation() &&
            (await tree.status()).changes.some(item => item.area === 'conflict');
          if (!conflicted) throw error;
          emit('output', 'Git stopped with conflicts.\n');
        }
        continue;
      }
      if (step.output === 'cleanup') {
        if (!run.cleanup) throw new Error('Start this action from the Agent menu.');
        const { remote, base } = await variables(tree, action, ['{remote}{base}'], run.inputs ?? {});
        return await cleanUp({ tree, remote, base, host: run.cleanup, signal, emit, lock: run.lock, ask: extra => {
          emit('step', `${agent.name} · checking branches`);
          return startAgent(agent.read, fill(step.agent, { ...values, ...extra }), tree.repo.path, run.env, text => emit('output', text), signal);
        } });
      }
      const conflicts = (await tree.status()).changes.filter(item => item.area === 'conflict');
      if (step.when === 'conflicts' && !conflicts.length) {
        emit('step', 'No conflicts, so the agent was not needed');
        continue;
      }
      // Conflicted files change as the steps run, so read them again for each prompt.
      const prompt = fill(step.agent, { ...values, conflictedFiles: conflicts.map(item => '- ' + item.path).join('\n') || '(none)' });
      const commitMerge = step.commit ? await prepareMergeCommit(run) : undefined;
      emit('step', `${agent.name} · ${step.mode === 'read' ? 'reading' : 'editing'}`);
      const reply = await startAgent(step.mode === 'read' ? agent.read : agent.edit, prompt, tree.repo.path, run.env,
        text => emit('output', text), signal);
      if (step.output === 'blastRadius') blastReply = reply;
      else if (step.mode !== 'read') edited = true;
      else if (step.output !== 'commitMessage') answer = reply.trim() || undefined;
      if (step.output === 'commitMessage') {
        commitMessage = cleanMessage(reply);
        if (!commitMessage) throw new Error('The agent did not reply with a commit message.');
      }
      if (commitMerge) committed = await commitMerge();
    }
    const message = committed ?? (blastReply !== undefined && !edited && !commitMessage && !answer
      ? 'The blast radius is ready.' : await summary(tree, edited, commitMessage, answer));
    return { status: 'done', message, commitMessage, answer, blastReply, undo: Boolean(backup), backup };
  } catch (error) {
    const canceled = signal.aborted;
    return {
      status: canceled ? 'canceled' : 'failed', message: canceled ? 'Canceled.' : (error as Error).message,
      undo: Boolean(backup), backup,
    };
  }
}

async function summary(tree: Worktree, edited: boolean, commitMessage?: string, answer?: string) {
  if (commitMessage) return 'The commit message is ready to review.';
  if (answer && !edited) return 'The agent replied.';
  const conflicts = (await tree.status()).changes.filter(item => item.area === 'conflict');
  if (!conflicts.length) return (await tree.operation()) ? 'Ready to continue.' : 'Done.';
  const marked: string[] = [];
  for (const item of conflicts) {
    if (markers.test(await conflictText(tree, item.path) ?? '')) marked.push(item.path);
  }
  if (!edited) return `${countFiles(conflicts.length)} still conflicted.`;
  if (marked.length) return `${countFiles(marked.length)} still contain conflict markers: ${marked.join(', ')}.`;
  return `The agent resolved ${countFiles(conflicts.length)}. Review each one, stage it, then choose Continue.`;
}
