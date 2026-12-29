import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { createServer } from 'node:net';
import { chmod, copyFile, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { Git, redact, Worktree } from './git';
import { agentInputs } from '../shared';
import type { CleanupHost } from './cleanup';
import { addNewDefaults, agentEnvironment, defaultCatalog, loginPath, parseCatalog, pickAgent, runAgentAction } from './agent';
import { findBase, reviewBranch } from './branch';
import { findTrustedRepository, isTrusted, repositoryIdentity } from './trust';
import { readLink, readRequest, scheme, sendReply } from './command';
import type { OpenReply, OpenRequest } from './command';
import { blastCacheLimit, blastResult, branchKey, forgetCodebase, codebase, DiskFifoCache, isBlastResult, measure } from './blast';
import type { Action, BranchBase, BranchFocus, AgentCatalog, AgentInputs, AgentResult, BlastResult, BlastRun, BlastTarget, BlastView, Change, CommitTags, IgnoreRequest, Comparison, Confirmation, ConfirmationChoice, FindOptions, HistorySearch, Settings, Theme, Workspace, WorktreeEntry, NewWorktree, Removal, Requested } from '../shared';

const squirrel = process.platform === 'win32' && require('electron-squirrel-startup');
// Packaged copies share one window. Development builds can run beside the installed app.
const startRequest = readRequest(process.argv);
const primary = !squirrel && (!app.isPackaged || app.requestSingleInstanceLock({ request: startRequest }));
const origin = 'warden://app';
const page = origin + '/index.html';
const repos = new Map<string, { tree: Worktree; stop(): void; acknowledge(): void }>();
const locks = new Map<string, Promise<unknown>>();
const pending = new Map<string, (answer?: string) => void>();
const confirmations = new Map<string, (approved: boolean, chosen?: string[]) => void>();
const themeValues: Theme[] = ['dark', 'light', 'system'];
type WindowState = { width: number; height: number; maximized: boolean };
type StoredSettings = Settings & {
  trustedRepositories: Record<string, string>; workspace: Workspace; windowState?: WindowState;
  /** Built-in agent actions already added to the actions file, so removed ones stay removed. */
  offeredActions?: string[];
};
let settings: StoredSettings = { recent: [], theme: 'dark', trustedRepositories: {}, workspace: { paths: [], activePath: null } };
let environment: NodeJS.ProcessEnv = {};
let window: BrowserWindow | undefined;
let cleanupCredentials: (() => void) | undefined;
const settingsFile = () => join(app.getPath('userData'), 'settings.json');
const actionsFile = () => join(app.getPath('userData'), 'agent-actions.json');
/** Agent actions in progress, by repository. `backup` is the commit Undo returns to after the run. */
const agentRuns = new Map<string, { controller: AbortController; done: boolean; backup?: string; name: string }>();
/** Blast radius estimates, kept in memory and on disk until the oldest are dropped to stay under 100 MB. */
let blastStore: DiskFifoCache<BlastResult> | undefined;
const blastCache = () => blastStore ??= new DiskFifoCache(join(app.getPath('userData'), 'blast-cache'), blastCacheLimit, isBlastResult);

protocol.registerSchemesAsPrivileged([{ scheme: 'warden', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }]);

function writeSettings(next = settings) {
  const target = settingsFile();
  writeFileSync(target + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 });
  renameSync(target + '.tmp', target);
  settings = next;
  return settings;
}

function readWorkspace(value?: Partial<Workspace> | null): Workspace {
  const paths = Array.isArray(value?.paths)
    ? [...new Set(value.paths.filter(path => typeof path === 'string' && isAbsolute(path) && !path.includes('\0')))]
    : [];
  const worktrees = Object.fromEntries(Object.entries(value?.worktrees ?? {}).filter(([root, target]) =>
    paths.includes(root) && typeof target === 'string' && isAbsolute(target) && !target.includes('\0')));
  return { paths, worktrees, activePath: value?.activePath && paths.includes(value.activePath) ? value.activePath : null };
}

function send(channel: string, value?: unknown) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
}

function git() { return new Git(settings.git, environment); }

function active() {
  if (!window || window.isDestroyed()) throw new Error('Git Warden window is closed.');
  return window;
}

function lookup(id: string) {
  const value = repos.get(id);
  if (!value) throw new Error('Open and trust this repository first.');
  return value.tree;
}

function route<Args extends unknown[], Return>(channel: string, handler: (...args: Args) => Return) {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: Args) => {
    if (event.sender !== window?.webContents || event.senderFrame?.parent || event.senderFrame?.url !== page) {
      throw new Error('This window cannot access Git Warden.');
    }
    return handler(...args);
  });
}

function confirm(title: string, detail: string, button: string, enterConfirms = false) {
  const prompt: Confirmation = { id: randomUUID(), title, detail, button, enterConfirms };
  return new Promise<boolean>(resolve => {
    active().webContents.send('confirmationPrompt', prompt);
    confirmations.set(prompt.id, resolve);
  });
}

/** Shows a dialog with a checkbox for each choice. Resolves to the checked ids, or undefined when the user cancels. */
function choose(title: string, detail: string, button: string, choices: ConfirmationChoice[]) {
  const prompt: Confirmation = { id: randomUUID(), title, detail, button, enterConfirms: false, choices };
  return new Promise<string[] | undefined>(resolve => {
    active().webContents.send('confirmationPrompt', prompt);
    confirmations.set(prompt.id, (approved, chosen = []) =>
      resolve(approved ? choices.map(choice => choice.id).filter(id => chosen.includes(id)) : undefined));
  });
}

function cancelConfirmations() {
  for (const resolve of confirmations.values()) resolve(false);
  confirmations.clear();
}

function openWatch(tree: Worktree) {
  let timer: NodeJS.Timeout | undefined;
  const stops: (() => void)[] = [];
  const refresh = () => send('refresh', tree.repo.id);
  for (const path of new Set([tree.repo.path, tree.gitPath, tree.common])) {
    let retry: NodeJS.Timeout | undefined;
    let watcher: ReturnType<typeof watch> | undefined;
    function listen() {
      try {
        watcher = watch(path, { recursive: true }, (_type, filename) => {
          if (filename?.endsWith('.lock') || filename?.match(/^(?:\.git[\\/])?objects[\\/]/) &&
              (path !== tree.repo.path || filename.startsWith('.git'))) return;
          clearTimeout(timer);
          timer = setTimeout(refresh, 325);
        });
        watcher.once('error', recover);
      } catch { recover(); }
    }
    function recover() {
      watcher?.close();
      retry = setTimeout(() => { refresh(); listen(); }, 10_000);
    }
    listen();
    stops.push(() => { clearTimeout(retry); watcher?.close(); });
  }
  return {
    acknowledge() { clearTimeout(timer); },
    stop() { clearTimeout(timer); stops.forEach(stop => stop()); },
  };
}

async function installAskpass() {
  const folder = await mkdtemp(join(tmpdir(), 'warden-'));
  const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\warden-' + randomUUID() : join(folder, 'prompt.sock');
  const token = randomBytes(32).toString('hex');
  const server = createServer({ allowHalfOpen: true }, socket => {
    let packet = '';
    socket.setEncoding('utf8');
    socket.once('error', () => socket.destroy());
    socket.setTimeout(310_000, () => socket.destroy());
    socket.on('data', data => {
      packet += data;
      if (packet.length > 8192) socket.destroy();
    });
    socket.on('end', () => {
      try {
        const request = JSON.parse(packet);
        if (request.token !== token || typeof request.prompt !== 'string' || !window || window.isDestroyed()) {
          socket.end('{}'); return;
        }
        const id = randomUUID();
        const timeout = setTimeout(() => pending.get(id)?.(), 300_000);
        pending.set(id, answer => {
          pending.delete(id);
          clearTimeout(timeout);
          if (!socket.destroyed) socket.end(JSON.stringify({ answer }));
        });
        socket.once('close', () => pending.get(id)?.());
        send('credentialPrompt', {
          id, prompt: redact(request.prompt), secret: !/^\s*(?:username\b|are you sure you want to continue connecting\b)/i.test(request.prompt),
        });
      } catch { socket.end('{}'); }
    });
  });
  try {
    const script = join(folder, 'askpass.cjs');
    const wrapper = join(folder, 'askpass.sh');
    await copyFile(join(__dirname, 'askpass.cjs'), script);
    await writeFile(wrapper, '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "$WARDEN_ELECTRON" "$WARDEN_ASKPASS_SCRIPT" "$@"\n');
    await chmod(wrapper, 0o700);
    await new Promise<void>((accept, reject) => {
      server.once('error', reject);
      server.listen(socketPath, accept);
    });
    cleanupCredentials = () => {
      for (const callback of pending.values()) callback();
      server.close();
      void rm(folder, { recursive: true, force: true }).catch(() => {});
    };
    return {
      GIT_ASKPASS: process.env.GIT_ASKPASS || wrapper,
      SSH_ASKPASS: process.env.SSH_ASKPASS || wrapper,
      SSH_ASKPASS_REQUIRE: process.env.SSH_ASKPASS_REQUIRE || 'prefer',
      WARDEN_ELECTRON: process.execPath, WARDEN_ASKPASS_SCRIPT: script,
      WARDEN_ASKPASS_PIPE: socketPath, WARDEN_ASKPASS_TOKEN: token,
    };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

async function openRepository(path: string, mode: 'open' | 'init' | 'clone', source?: string, restoring?: BrowserWindow, linked?: Worktree) {
  if (typeof path !== 'string' || !isAbsolute(path) || !['open', 'init', 'clone'].includes(mode)) {
    throw new Error('Choose a folder for the repository.');
  }
  const folder = await realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (restoring && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw new Error('The repository folder is unavailable. Check its location or drive and retry.');
    }
    throw error;
  });
  if (linked && (folder !== path || !(await linked.worktrees()).some(entry => entry.path === path))) {
    throw new Error('This worktree is no longer registered. Refresh the worktree list.');
  }
  const existing = repos.get(folder);
  if (mode === 'open' && existing && !restoring && !linked) return existing.tree.repo;
  const url = source?.trim();
  if (mode === 'clone' && (!url || /^\s*-/.test(url) || /[\r\n\0]/.test(url))) throw new Error('Enter a valid Git remote URL or local path.');
  const trusted = mode === 'open' ? await findTrustedRepository(settings.trustedRepositories, folder) : undefined;
  if (restoring && trusted?.path !== path) throw new Error('This repository needs your approval. Retry to open it.');
  if (!trusted) {
    const detail = folder + (mode === 'clone' ? '\nSource: ' + redact(url!) : '') +
      '\n\nGit can invoke configured credential helpers, hooks, and filters. Git Warden will remember your approval for this repository and any repositories or worktrees inside its folder.';
    if (!(await confirm(mode === 'clone' ? 'Clone this repository?' : 'Trust this repository?', detail,
      mode === 'clone' ? 'Clone and trust' : 'Trust and open', mode !== 'clone'))) return;
  }
  const client = git();
  if (mode === 'init') {
    await client.run(folder, ['init']);
  } else if (mode === 'clone') {
    if ((await readdir(folder)).length) throw new Error('Choose an empty folder for the clone.');
    await client.run(folder, ['clone', '--progress', '--', url!, folder],
      { progress: message => send('progress', { message }) });
  }
  const tree = await client.open(folder);
  const identity = await repositoryIdentity(tree.repo.path);
  tree.repo.identity = identity;
  if (linked && (tree.common !== linked.common || tree.repo.path !== path || !identity)) {
    throw new Error('The selected folder is no longer part of this repository.');
  }
  if (trusted && (trusted.path !== tree.repo.path || trusted.identity !== identity)) {
    throw new Error('The repository changed while opening. Open it again to confirm trust.');
  }
  if (restoring && (restoring !== window || !settings.workspace.paths.includes(linked?.repo.path ?? path))) return;
  if (!restoring) writeSettings({
    ...settings,
    trustedRepositories: !trusted && identity
      ? { ...settings.trustedRepositories, [tree.repo.path]: identity }
      : settings.trustedRepositories,
    recent: linked ? settings.recent : [tree.repo.path, ...settings.recent.filter(item => item !== tree.repo.path)].slice(0, 12),
  });
  if (!repos.has(tree.repo.id)) repos.set(tree.repo.id, { tree, ...openWatch(tree) });
  return tree.repo;
}

async function restoreRepository(path: string, owner: BrowserWindow) {
  const root = await openRepository(path, 'open', undefined, owner);
  const selected = settings.workspace.worktrees?.[path];
  if (!root || !selected || selected === path) return root;
  try {
    const restored = await openRepository(selected, 'open', undefined, owner, lookup(root.id));
    if (restored) {
      closeRepository(root.id);
      return restored;
    }
  } catch { /* Keep the original folder usable if a linked worktree disappeared or lost trust. */ }
  return root;
}

/** Requests from the `git-warden` command that the window has not taken yet, and the one it is showing. */
const openRequests: OpenRequest[] = startRequest ? [startRequest] : [];
let showing: { request: OpenRequest; path?: string } | undefined;

function finishOpenRequest(error?: string) {
  if (!showing) return;
  const { request, path } = showing;
  showing = undefined;
  const reply: OpenReply = error || !path ? { error: error || 'Git Warden could not open this folder.' } : { path };
  sendReply(request, reply);
}

/** Links can come from web pages, so they only reach folders inside repositories the user has already trusted. */
function checkLink(path: string) {
  const folder = resolve(path);
  if (!Object.keys(settings.trustedRepositories).some(root => folder === root || folder.startsWith(root + sep))) {
    throw new Error('A link asked to open ' + folder + ', which is not in a repository you have trusted. Open it in Git Warden first, then use the link again.');
  }
}

async function openRepositoryAt({ path, branch, reply }: OpenRequest): Promise<Requested> {
  if (!reply) checkLink(path);
  const known = new Set(repos.keys());
  const root = await openRepository(path, 'open');
  if (!root || !branch) return { repository: root };
  const tree = lookup(root.id);
  try {
    const entry = (await listWorktrees(tree)).find(item => !item.detached && item.branch === branch);
    if (entry?.state === 'missing') throw new Error(`The worktree folder for ${branch} is unavailable: ${entry.path}`);
    if (entry && entry.path !== root.path) {
      const repository = await openRepository(entry.path, 'open', undefined, undefined, tree);
      if (!known.has(root.id)) closeRepository(root.id);
      return { repository };
    }
    if (!entry) {
      if (agentRuns.get(root.id)?.done === false) throw new Error('An agent action is running in this repository. Wait for it to finish, then switch branches.');
      if (!reply && !(await confirm('Switch branches?', `A link asked to switch ${root.path} to ${branch}.`, 'Switch branch'))) {
        throw new Error(`The link needs ${branch}, and the folder was not switched to it.`);
      }
      await withRepositoryLock(tree, () => tree.action({ name: 'switch', value: branch }));
    }
    return { repository: root };
  } catch (error) {
    // Show the folder with the reason its branch could not be opened.
    return { repository: root, error: (error as Error).message };
  }
}

async function openRequested(request: OpenRequest): Promise<Requested> {
  const result = await openRepositoryAt(request);
  const { repository } = result;
  if (!repository || result.error || (request.base === undefined && request.file === undefined)) return result;
  try {
    const tree = lookup(repository.id);
    const base = request.base === undefined ? undefined : await findBase(tree, request.base);
    // An absolute path can point into the folder the command named or the worktree that has the branch.
    const absolute = request.file !== undefined && isAbsolute(request.file);
    const roots = absolute ? [repository.path, await realpath(request.path)] : [];
    const root = roots.find(item => request.file!.startsWith(item + sep));
    if (absolute && !root) throw new Error(`${request.file} is outside ${repository.path}.`);
    const path = (root ? request.file!.slice(root.length + 1) : request.file)?.replace(/^\.[\\/]/, '');
    const wanted = path === undefined ? undefined : { path: process.platform === 'win32' ? path.replaceAll('\\', '/') : path, line: request.line };
    const { branch, review } = await reviewBranch(tree, { base, focus: wanted });
    return { repository, view: { branch, base, focus: review.focus } };
  } catch (error) {
    return { repository, error: (error as Error).message };
  }
}

async function takeOpenRequest(): Promise<Requested | undefined> {
  const request = openRequests.shift();
  if (!request) return;
  finishOpenRequest('Git Warden moved on to another request.');
  const current = showing = { request, path: undefined as string | undefined };
  try {
    const result = await openRequested(request);
    current.path = result.repository?.path;
    if (!result.repository) finishOpenRequest('The repository was not approved in Git Warden.');
    return result;
  } catch (error) {
    return { error: (error as Error).message };
  }
}

const reads = new Map<string, { id: string; controller: AbortController }>();

async function readRepository<T>(id: string, token: string | undefined, read: (tree: Worktree) => Promise<T>) {
  const tree = lookup(id);
  if (!token) return read(tree);
  if (typeof token !== 'string' || reads.has(token)) throw new Error('Invalid read token.');
  const controller = new AbortController();
  reads.set(token, { id, controller });
  try { return await read(tree.forRead(controller.signal)); }
  catch (error) {
    // Only an explicitly disposed renderer request can ignore its result.
    if (controller.signal.reason !== 'disposed') throw error;
  } finally { reads.delete(token); }
}

function closeRepository(id: string) {
  for (const read of reads.values()) if (read.id === id) read.controller.abort();
  const entry = repos.get(id);
  if (entry) { entry.stop(); forgetCodebase(entry.tree); }
  const agent = agentRuns.get(id);
  if (agent?.done && !agent.backup) agentRuns.delete(id);
  repos.delete(id);
}

async function listWorktrees(tree: Worktree): Promise<WorktreeEntry[]> {
  return Promise.all((await tree.worktrees()).map(async entry => {
    try {
      const path = await realpath(entry.path);
      const identity = await repositoryIdentity(path);
      if (!identity || path !== entry.path) return { ...entry, state: 'missing' as const };
      return await isTrusted(settings.trustedRepositories, path, identity) ? entry : { ...entry, state: 'untrusted' as const };
    } catch { return { ...entry, state: 'missing' as const }; }
  }));
}

async function withRepositoryLock<T>(tree: Worktree, operation: () => Promise<T>, notify = true) {
  const prior = locks.get(tree.common);
  const task = (prior?.catch(() => {}) ?? Promise.resolve()).then(operation);
  locks.set(tree.common, task);
  try { return await task; }
  finally {
    if (locks.get(tree.common) === task) locks.delete(tree.common);
    if (notify) send('refresh', tree.repo.id);
  }
}

async function trustedIdentity(path: string) {
  if (!isAbsolute(path) || await realpath(path) !== path) throw new Error('The worktree folder changed.');
  const trusted = await findTrustedRepository(settings.trustedRepositories, path);
  if (trusted?.path !== path) throw new Error('Open and trust this worktree before removing it.');
  return trusted.identity;
}

/** Removes a reviewed worktree and forgets its trust. Call it while holding the repository lock. */
async function removeLinkedWorktree(tree: Worktree, preview: Removal, deleteBranch: boolean) {
  const identity = await trustedIdentity(preview.path);
  if (identity !== preview.identity || repos.has(preview.path)) throw new Error('Switch away from the worktree and review it again.');
  const warning = await tree.removeWorktree(preview, identity, deleteBranch);
  const trustedRepositories = { ...settings.trustedRepositories };
  delete trustedRepositories[preview.path];
  try { writeSettings({ ...settings, trustedRepositories, recent: settings.recent.filter(path => path !== preview.path) }); }
  catch { return [warning, 'Worktree removed, but its saved settings could not be cleared.'].filter(Boolean).join(' '); }
  return warning;
}

function cleanupHost(tree: Worktree): CleanupHost {
  return {
    inspect: async path => {
      if (repos.has(path) || settings.workspace.paths.includes(path)) throw new Error('Its worktree is open in a tab.');
      return tree.inspectRemoval(path, await trustedIdentity(path));
    },
    remove: preview => removeLinkedWorktree(tree, preview, false),
    choose: (choices, base) => choose('Delete merged branches?',
      `Git Warden will delete the branches you check from ${tree.repo.name}. Branches on the remote stay. Compared with ${base}.`,
      'Delete selected', choices),
  };
}

async function readActions() {
  const file = actionsFile();
  const text = await readFile(file, 'utf8').catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    const initial = JSON.stringify(defaultCatalog, null, 2) + '\n';
    await writeFile(file, initial, { flag: 'wx' }).catch(() => {});
    return readFile(file, 'utf8');
  });
  const catalog = parseCatalog(text);
  const builtIn = defaultCatalog.actions.map(action => action.name);
  const offered = settings.offeredActions ?? [];
  const upgrade = addNewDefaults(text, offered);
  if (upgrade.text) {
    // Write only if the file is unchanged since it was read, so an edit in progress is never overwritten.
    if (await readFile(file, 'utf8') !== text) return catalog;
    await writeFile(file + '.tmp', upgrade.text);
    await rename(file + '.tmp', file);
  }
  if (!builtIn.every(name => offered.includes(name))) {
    writeSettings({ ...settings, offeredActions: [...new Set([...offered, ...builtIn])] });
  }
  return upgrade.text ? parseCatalog(upgrade.text) : catalog;
}

async function agentCatalog(): Promise<AgentCatalog> {
  try {
    const { agents, actions } = await readActions();
    const { agent, chosen, installed } = await pickAgent(agents, settings.agent, agentEnvironment(await loginPath()));
    return {
      file: actionsFile(), agent, chosen, actions,
      agents: Object.keys(agents).map(id => ({ id, name: agents[id].name, installed: installed[id] })),
    };
  } catch (error) {
    return { file: actionsFile(), agent: settings.agent ?? '', chosen: false, agents: [], actions: [], error: (error as Error).message };
  }
}

function readInputs(value: unknown): AgentInputs {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid action inputs.');
  const inputs: AgentInputs = {};
  let size = 0;
  for (const [name, text] of Object.entries(value)) {
    if (!(agentInputs as readonly string[]).includes(name) || typeof text !== 'string') throw new Error('Invalid action inputs.');
    size += text.length;
    inputs[name as keyof AgentInputs] = text;
  }
  if (size > 400_000) throw new Error('This hunk is too large to send to the agent.');
  return inputs;
}

/** Runs one agent action at a time per repository, so Cancel and Undo know which run they belong to. */
async function withAgentRun<T extends { backup?: string }>(id: string, name: string, operation: (signal: AbortSignal) => Promise<T>) {
  if (agentRuns.get(id)?.done === false) throw new Error('An agent action is already running in this repository.');
  const entry = { controller: new AbortController(), done: false, name, backup: undefined as string | undefined };
  agentRuns.set(id, entry);
  try {
    const result = await operation(entry.controller.signal);
    entry.backup = result.backup;
    return result;
  } finally {
    entry.done = true;
    send('refresh', id);
  }
}

async function startAgentAction(id: string, name: string, rawInputs?: unknown, grouped = false) {
  const inputs = readInputs(rawInputs);
  const tree = lookup(id);
  if (agentRuns.get(id)?.done === false) throw new Error('An agent action is already running in this repository.');
  const { agents, actions } = await readActions();
  const action = actions.find(item => item.name === name);
  if (!action) throw new Error('This action is no longer in the actions file.');
  const result = await withAgentRun(id, name, async signal => {
    const env = agentEnvironment(await loginPath());
    const { agent } = await pickAgent(agents, settings.agent, env);
    return runAgentAction({
      tree, action, agent: agents[agent], env, inputs, signal, grouped: grouped === true, cleanup: cleanupHost(tree),
      emit: (kind, text) => send('agentEvent', { repo: id, kind, text }),
      lock: operation => withRepositoryLock(tree, operation),
    });
  });
  const { backup: _backup, blastReply: _reply, ...reply } = result;
  return reply;
}

/** The Blast radius action and the agent that runs it. `salt` changes when either does, so old estimates are not reused. */
async function blastSetup() {
  const { agents, actions } = await readActions();
  const action = actions.find(item => item.contexts.includes('blast') &&
    item.steps.some(step => 'agent' in step && step.output === 'blastRadius'));
  if (!action) throw new Error('The actions file has no Blast radius action. Choose Reset agent actions in Settings to restore it.');
  const env = agentEnvironment(await loginPath());
  const { agent } = await pickAgent(agents, settings.agent, env);
  const command = agents[agent];
  return { action, env, agent: command, salt: JSON.stringify([command.read, command.edit, action.steps, action.variables]) };
}

async function blastRadius(tree: Worktree, target: BlastTarget): Promise<BlastView> {
  const { salt } = await blastSetup();
  const { measure: measured } = await measure(tree, target, salt);
  const cache = blastCache();
  return { measure: measured, result: await cache.get(measured.key), cache: cache.stats() };
}

async function analyzeBlastRadius(id: string, target: BlastTarget): Promise<BlastRun> {
  const tree = lookup(id);
  if (agentRuns.get(id)?.done === false) throw new Error('An agent action is already running in this repository.');
  const { action, env, agent, salt } = await blastSetup();
  const measurement = await measure(tree, target, salt);
  const { measure: measured } = measurement;
  let view: BlastView | undefined;
  const result = await withAgentRun(id, action.name, async signal => {
    const done = await runAgentAction({
      tree, action, agent, env, signal,
      values: { scope: measured.scope, changedFiles: measurement.files, diff: measurement.diff },
      emit: (kind, text) => send('agentEvent', { repo: id, kind, text }),
      lock: operation => withRepositoryLock(tree, operation),
    });
    if (done.status !== 'done') return done;
    try {
      const estimate = blastResult(done.blastReply ?? '', measurement, await codebase(tree), agent.name);
      const cache = blastCache();
      await cache.set(measured.key, estimate);
      view = { measure: measured, result: estimate, cache: cache.stats() };
      return done;
    } catch (error) {
      return { ...done, status: 'failed' as const, message: (error as Error).message };
    }
  });
  const { backup: _backup, blastReply: _reply, ...run } = result;
  return { view, run: run as AgentResult };
}

async function undoAgentAction(id: string) {
  const tree = lookup(id);
  const entry = agentRuns.get(id);
  if (!entry?.done || !entry.backup) throw new Error('There is nothing to undo.');
  const backup = entry.backup;
  if (!(await confirm(`Undo “${entry.name}”?`,
    `Git Warden will abort any merge or rebase in progress and reset ${tree.repo.name} to ${backup.slice(0, 12)}, ` +
    'where it was before the action. Changes to tracked files since then, including the agent’s edits, will be lost. ' +
    'New untracked files are kept.', 'Undo action'))) return false;
  await withRepositoryLock(tree, async () => {
    const operation = await tree.operation();
    if (operation) await tree.run([operation.kind === 'cherry-pick' ? 'cherry-pick' : operation.kind, '--abort']);
    await tree.run(['reset', '--hard', backup]);
  });
  agentRuns.delete(id);
  return true;
}

function installRoutes() {
  route('settings', () => settings);
  route('workspace', () => settings.workspace);
  route('saveWorkspace', (workspace: Workspace) => { writeSettings({ ...settings, workspace: readWorkspace(workspace) }); });
  route('restoreTab', (path: string) => {
    if (!settings.workspace.paths.includes(path)) return;
    return restoreRepository(path, active());
  });
  route('theme', (theme: Theme) => {
    if (!themeValues.includes(theme)) throw new Error('Unknown theme.');
    settings.theme = theme;
    return writeSettings();
  });
  route('chooseGit', async () => {
    const result = await dialog.showOpenDialog(active(), { title: 'Choose Git executable', properties: ['openFile'] });
    if (result.canceled) return settings;
    const executable = result.filePaths[0];
    const output = await new Git(executable).run(app.getPath('home'), ['--version']);
    if (!output.toString().startsWith('git version ')) throw new Error('The selected file is not a Git executable.');
    settings.git = executable;
    settings.gitVersion = output.toString().trim();
    for (const [id, { tree, stop, acknowledge }] of repos) {
      repos.set(id, { tree: new Worktree(git(), tree.repo, tree.gitPath, tree.common), stop, acknowledge });
    }
    return writeSettings();
  });
  route('directory', async () => {
    const result = await dialog.showOpenDialog(active(), { title: 'Choose repository folder', properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? undefined : result.filePaths[0];
  });
  route('open', (path: string, mode: 'open' | 'init' | 'clone', source?: string) => openRepository(path, mode, source));
  route('hasOpenRequest', () => openRequests.length > 0);
  route('takeOpenRequest', takeOpenRequest);
  route('finishOpenRequest', finishOpenRequest);
  route('close', closeRepository);
  route('worktrees', (id: string) => listWorktrees(lookup(id)));
  route('createWorktree', (id: string, input: NewWorktree) => {
    const tree = lookup(id);
    return withRepositoryLock(tree, async () => {
      const path = await tree.createWorktree(input);
      try {
        const identity = await repositoryIdentity(path);
        const created = await git().open(path);
        if (!identity || created.repo.path !== path || created.common !== tree.common ||
            !(await tree.worktrees()).some(item => item.path === path && item.branch === input.branch)) {
          throw new Error('Could not verify the new worktree.');
        }
        writeSettings({ ...settings, trustedRepositories: { ...settings.trustedRepositories, [path]: identity } });
      } catch (error) {
        throw new Error('Worktree created at ' + path + '. Open it from the dropdown to verify trust. ' + (error as Error).message);
      }
      return path;
    });
  });
  route('inspectRemoval', async (id: string, path: string) => {
    const tree = lookup(id);
    return tree.inspectRemoval(path, await trustedIdentity(path));
  });
  route('removeWorktree', (id: string, preview: Removal, deleteBranch: boolean) => {
    const tree = lookup(id);
    return withRepositoryLock(tree, () => removeLinkedWorktree(tree, preview, deleteBranch === true));
  });
  route('changeCount', async (id: string, path: string) => {
    const source = lookup(id);
    if (await realpath(path) !== path || (await findTrustedRepository(settings.trustedRepositories, path))?.path !== path) {
      throw new Error('Trust this worktree first.');
    }
    const target = await git().open(path);
    if (target.common !== source.common || target.repo.path !== path) throw new Error('Worktree changed.');
    return target.changeCount();
  });
  route('switchWorktree', (id: string, path: string) => openRepository(path, 'open', undefined, undefined, lookup(id)));
  route('snapshot', (id: string) => {
    repos.get(id)?.acknowledge();
    return lookup(id).snapshot();
  });
  route('commitTags', (id: string, commit: string) => lookup(id).commitTags(commit));
  route('tagStatus', (id: string, remote: string, tags: CommitTags['tags']) => lookup(id).tagStatus(remote, tags));
  route('cancelRead', (token: string) => { reads.get(token)?.controller.abort('disposed'); });
  route('diff', (id: string, change: Change, comparison?: Comparison, token?: string, line?: number) =>
    readRepository(id, token, tree => tree.diff(change, comparison, line)));
  route('branchReview', (id: string, options: BranchBase & { focus?: BranchFocus }, token?: string) =>
    readRepository(id, token, tree => reviewBranch(tree, options)));
  route('history', (id: string, path?: string, limit?: number, search?: HistorySearch, token?: string) =>
    readRepository(id, token, tree => tree.history(path, limit, search)));
  route('review', (id: string, target: string, base?: string, parent?: number, token?: string) =>
    readRepository(id, token, tree => tree.review(target, base, parent)));
  route('conflict', (id: string, change: Change, token?: string) =>
    readRepository(id, token, tree => tree.conflict(change)));
  route('ignoreTargets', (id: string, changes: Change[]) => lookup(id).ignoreTargets(changes));
  route('ignorePreview', (id: string, changes: Change[], request: IgnoreRequest) => lookup(id).ignorePreview(changes, request));
  route('searchChanges', (id: string, options: FindOptions, comparison?: Comparison, token?: string) =>
    readRepository(id, token, tree => tree.searchChanges(options, comparison)));
  route('credential', (id: string, answer?: string) => {
    if (answer !== undefined && (typeof answer !== 'string' || /[\r\n\0]/.test(answer))) throw new Error('Enter a single line.');
    pending.get(id)?.(answer);
  });
  route('confirmation', (id: string, approved: boolean, chosen?: unknown) => {
    const resolve = confirmations.get(id);
    confirmations.delete(id);
    resolve?.(approved === true, Array.isArray(chosen) ? chosen : undefined);
  });
  route('agentActions', agentCatalog);
  // An empty name returns to picking the first installed agent.
  route('chooseAgent', (agent: string) => {
    if (typeof agent !== 'string') throw new Error('Choose an agent.');
    return writeSettings({ ...settings, agent: agent || undefined });
  });
  route('editAgentActions', async () => {
    await readActions().catch(() => {});
    const failure = await shell.openPath(actionsFile());
    if (failure) throw new Error(failure);
  });
  route('resetAgentActions', async () => {
    if (!(await confirm('Reset agent actions?',
      'Git Warden will replace the actions file with the built-in agents and actions. Actions and agent commands you ' +
      'added or changed will be lost.', 'Reset actions'))) return false;
    const file = actionsFile();
    await writeFile(file + '.tmp', JSON.stringify(defaultCatalog, null, 2) + '\n');
    await rename(file + '.tmp', file);
    writeSettings({ ...settings, offeredActions: defaultCatalog.actions.map(action => action.name) });
    return true;
  });
  route('runAgentAction', startAgentAction);
  route('cancelAgentAction', (id: string) => { agentRuns.get(id)?.controller.abort(); });
  route('undoAgentAction', undoAgentAction);
  route('branchRisk', (id: string, { base, remote }: BranchBase, token?: string) =>
    readRepository(id, token, async tree => {
      const key = await branchKey(tree, remote, (await blastSetup()).salt, base);
      return key ? (await blastCache().get(key))?.risk : undefined;
    }));
  route('blastRadius', (id: string, target: BlastTarget, token?: string) =>
    readRepository(id, token, tree => blastRadius(tree, target)));
  route('analyzeBlastRadius', analyzeBlastRadius);
  route('action', async (id: string, action: Action) => {
    const tree = lookup(id);
    if (action.name === 'updateRemoteTag' || action.name === 'deleteRemoteTag') {
      const deleting = action.name === 'deleteRemoteTag';
      return withRepositoryLock(tree, () => tree.updateRemoteTag(action, detail =>
        deleting ? confirm('Delete remote tag?', detail, 'Delete from remote')
          : confirm('Update remote tag?', detail, 'Update remote tag')), false);
    }
    if (action.name === 'deleteTag' && !(await confirm('Delete local tag?',
      `Delete ${action.value?.replace(/^refs\/tags\//, '')} from this repository? Remote copies will be kept.`, 'Delete locally'))) return false;
    if (action.name === 'discard') {
      const files = action.changes ?? (action.change ? [action.change] : []);
      if (!Array.isArray(files) || !files.length) throw new Error('Select a file first.');
      const untracked = files.filter(file => file.area === 'untracked');
      const unstaged = files.filter(file => file.area === 'unstaged');
      if (untracked.length + unstaged.length !== files.length) throw new Error('This action is unavailable for the selected files.');
      const count = (items: Change[]) => `${items.length} ${items.length === 1 ? 'file' : 'files'}`;
      const list = (items: Change[]) => {
        const names = items.slice(0, 10).map(file => file.path);
        if (items.length > names.length) names.push(`… and ${items.length - names.length} more`);
        return names.join('\n');
      };
      const discardTitle = `Discard unstaged changes in ${count(unstaged)}`;
      const deleteTitle = `Delete ${untracked.length} untracked ${untracked.length === 1 ? 'file' : 'files'}`;
      const discardDetail = 'Unstaged edits will be lost. Staged edits will be kept.';
      const deleteDetail = 'Untracked files will be permanently deleted from disk.';
      if (unstaged.length && untracked.length) {
        const detail = `${discardTitle}\n${list(unstaged)}\n\n${deleteTitle}\n${list(untracked)}\n\n${discardDetail}\n${deleteDetail}`;
        if (!(await confirm('Discard changes and delete untracked files?', detail, 'Discard and delete', true))) return;
      } else if (untracked.length) {
        if (!(await confirm(`${deleteTitle}?`, `${list(untracked)}\n\n${deleteDetail}`, 'Delete files', true))) return;
      } else if (!(await confirm(`${discardTitle}?`, `${list(unstaged)}\n\n${discardDetail}`, 'Discard changes', true))) return;
    }
    if (action.name === 'ignore' && action.ignore?.untrack === true) {
      const { tracked } = await tree.ignorePreview(action.changes ?? [], action.ignore);
      if (tracked.length) {
        const names = tracked.slice(0, 10);
        if (tracked.length > names.length) names.push(`… and ${tracked.length - names.length} more`);
        const files = `${tracked.length} ${tracked.length === 1 ? 'file' : 'files'}`;
        if (!(await confirm(`Stop tracking ${files} and ignore ${tracked.length === 1 ? 'it' : 'them'}?`,
          `${names.join('\n')}\n\nThe files stay on this computer. Your next commit removes them from the repository, ` +
          'and other people lose their copies when they pull that commit.', 'Stop tracking and ignore'))) return false;
      }
    }
    if (action.name === 'abort' && !(await confirm('Abort the current Git operation?',
      'Git will attempt to restore the state from before the operation. Conflict edits may be lost.', 'Abort operation'))) return;
    if (action.name === 'stashDrop' && !(await confirm('Drop this stash?', action.value ?? '', 'Drop stash'))) return;
    if (action.name === 'amend' && !(await confirm('Amend the latest commit?', 'This replaces the current commit.', 'Amend commit'))) return false;
    await withRepositoryLock(tree, () => tree.action(action, message => send('progress', { repo: id, message })), false);
  });
}

function readWindowState(value?: WindowState): WindowState | undefined {
  if (!value || ![value.width, value.height].every(n => Number.isInteger(n) && n > 0 && n <= 32767)) return;
  return { width: value.width, height: value.height, maximized: value.maximized === true };
}

const hidden = !app.isPackaged && !!process.env.WARDEN_SMOKE_ROOT && process.env.WARDEN_SHOW_WINDOW !== '1';

function createWindow() {
  const { width = 1440, height = 920, maximized } = settings.windowState ?? {};
  const owner = new BrowserWindow({
    width, height, show: false, minWidth: 850, minHeight: 570, backgroundColor: '#11151d',
    title: 'Git Warden', autoHideMenuBar: true, icon: join(__dirname, 'icon.png'),
    webPreferences: {
      // Offscreen rendering keeps animation frames running during hidden drag tests.
      offscreen: hidden && process.env.WARDEN_SCREENSHOTS !== '1', backgroundThrottling: !hidden,
      preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  window = owner;
  if (!hidden) {
    if (maximized) owner.maximize();
    owner.show();
  }
  // The native macOS app menu already provides Command+Q.
  if (process.platform !== 'darwin') {
    owner.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.control && !input.alt && !input.shift && !input.meta && input.key.toLowerCase() === 'q') {
        event.preventDefault();
        app.quit();
      }
    });
  }
  owner.on('close', () => {
    const { width, height } = owner.getNormalBounds();
    try {
      writeSettings({ ...settings, windowState: { width, height, maximized: owner.isMaximized() } });
    } catch (error) { console.warn('Could not save window size', error); }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) cancelConfirmations();
  });
  window.webContents.on('render-process-gone', cancelConfirmations);
  window.on('focus', () => send('refresh'));
  window.on('closed', () => {
    cancelConfirmations();
    for (const answer of pending.values()) answer();
    for (const item of repos.values()) item.stop();
    repos.clear();
    for (const read of reads.values()) read.controller.abort();
    for (const run of agentRuns.values()) run.controller.abort();
    agentRuns.clear();
    window = undefined;
  });
  void window.loadURL(page);
}

let started = false;
app.on('second-instance', (_event, _argv, _folder, data) => {
  receive((data as { request?: OpenRequest } | null)?.request);
});
// macOS sends clicked links as events, including the one that starts the app.
app.on('open-url', (event, url) => {
  event.preventDefault();
  const request = readLink(url);
  if (request) receive(request);
});

/** Brings the window forward and queues what a command or link asked for. */
function receive(request?: OpenRequest) {
  if (request) openRequests.push(request);
  if (!started) return;
  if (!window) createWindow();
  else {
    if (!hidden) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
    if (request) send('openRequest');
  }
  if (!hidden) app.focus({ steal: true });
}

if (!primary) app.quit();
else void app.whenReady().then(async () => {
  if (!app.isPackaged) app.dock?.setIcon(join(__dirname, 'icon.png'));
  try {
    const data = JSON.parse(readFileSync(settingsFile(), 'utf8'));
    settings = {
      recent: Array.isArray(data.recent) ? data.recent.filter((item: unknown) => typeof item === 'string') : [],
      workspace: readWorkspace(data.workspace),
      windowState: readWindowState(data.windowState),
      trustedRepositories: data.trustedRepositories && typeof data.trustedRepositories === 'object'
        ? Object.fromEntries(Object.entries(data.trustedRepositories).filter(
          (entry): entry is [string, string] => isAbsolute(entry[0]) && typeof entry[1] === 'string'))
        : {},
      theme: themeValues.includes(data.theme) ? data.theme : 'dark',
      git: typeof data.git === 'string' && isAbsolute(data.git) ? data.git : undefined,
      agent: typeof data.agent === 'string' ? data.agent : undefined,
      offeredActions: Array.isArray(data.offeredActions) ? data.offeredActions.filter((item: unknown) => typeof item === 'string') : undefined,
    };
  } catch { /* Use initial settings. */ }
  try { environment = await installAskpass(); }
  catch (error) { dialog.showErrorBox('Credential prompt unavailable', String(error)); }
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const assets: Record<string, string> = {
    'icon.png': 'image/png',
    'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8',
    'app.css': 'text/css; charset=utf-8', 'image-worker.js': 'text/javascript; charset=utf-8',
  };
  protocol.handle('warden', async request => {
    const url = new URL(request.url);
    const name = url.pathname.slice(1);
    if (url.hostname !== 'app' || !Object.hasOwn(assets, name)) return new Response(null, { status: 404 });
    return new Response(Uint8Array.from(await readFile(join(__dirname, name))), {
      headers: { 'Content-Type': assets[name], 'X-Content-Type-Options': 'nosniff' },
    });
  });
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else Menu.setApplicationMenu(null);
  const version = await git().run(app.getPath('home'), ['--version']).catch(() => undefined);
  settings.gitVersion = version?.toString().trim();
  if (app.isPackaged) app.setAsDefaultProtocolClient(scheme);
  installRoutes();
  createWindow();
  started = true;
  app.on('activate', () => { if (!window) createWindow(); });
});
app.on('before-quit', () => {
  for (const run of agentRuns.values()) run.controller.abort();
  cleanupCredentials?.();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
