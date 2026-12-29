export type Theme = 'dark' | 'light' | 'system';
export type Area = 'unstaged' | 'staged' | 'untracked' | 'conflict' | 'history';
export interface Change { path: string; oldPath?: string; status: string; area: Area }
export interface Repository { id: string; path: string; name: string; common: string; identity?: string }
export interface WorktreeEntry {
  path: string; branch: string; main: boolean; locked: boolean; detached: boolean; state?: 'missing' | 'untrusted';
}
export interface NewWorktree { path: string; branch: string; start?: string }
export interface Removal {
  path: string; identity: string; branch: string; mainPath?: string; head?: string;
  ignored: string[]; fingerprint: string; merged: boolean; detached: boolean;
}
export interface Remote { name: string; fetch: string; push: string }
export interface Operation { kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert'; canSkip: boolean }
export interface Snapshot {
  repo: Repository; branch: string; head?: string; upstream?: string; ahead: number; behind: number;
  refsVersion: string; changes: Change[]; branches: string[]; defaultBranch?: string; refs: string[]; remotes: Remote[];
  pushTarget?: { remote: string; ref: string }; stashes: { id: string; subject: string }[];
  operation?: Operation;
}
export interface Commit {
  id: string; parents: string[]; author: string; date: string; refs: string; subject: string;
  lane: number; from: string[]; to: string[];
}
export interface Comparison { base?: string; target: string }
export interface Review {
  comparison: Comparison; changes: Change[]; message?: string;
  /** A place to scroll to, in the new version of the file. */
  focus?: BranchFocus;
}
/** What a branch is compared with: a branch ref, or else the main branch of a remote. Neither picks one automatically. */
export interface BranchBase { base?: string; remote?: string }
export interface BranchFocus { path: string; line?: number }
/** Every change on the checked out branch since it split from its base. */
export interface BranchReview {
  branch: string; base: { name: string; ref: string }; commits: number; review: Review;
  /** True when the branch is itself the main branch that Git Warden would compare with. */
  onMain: boolean;
}
export interface Hunk { header: string; lines: string[] }
export interface FindOptions { query: string; caseSensitive: boolean; regex: boolean }
export interface FileMatch { area: Area; path: string }
/** Searches history in Git: commit messages, author names and emails, or text a commit added or removed. */
export interface HistorySearch { kind: 'message' | 'author' | 'changes'; query: string }
export interface AudioVersion { kind: 'audio'; size: number; bytes: Uint8Array<ArrayBuffer>; mime: string; hash: string; text?: undefined }
export type Version = AudioVersion | {
  kind: 'missing' | 'text' | 'image' | 'binary' | 'lfs' | 'large'; size: number; text?: string; bytes?: Uint8Array;
  /** Identifies image contents, so a refresh can keep an unchanged preview. */
  hash?: string;
};

const audioTypes = new Map([
  ['wav', 'audio/wav'], ['mp3', 'audio/mpeg'], ['ogg', 'audio/ogg'], ['oga', 'audio/ogg'],
  ['opus', 'audio/ogg'], ['flac', 'audio/flac'], ['m4a', 'audio/mp4'],
]);

export function audioMime(path: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  return extension ? audioTypes.get(extension) : undefined;
}

export interface Diff {
  svg?: boolean;
  kind: 'text' | 'image' | 'audio' | 'binary';
  before: Version; after: Version; hunks: Hunk[]; token?: string; note?: string;
}
export interface Conflict { base: Version; current: Version; incoming: Version; result: Version }
export type ActionName =
  | 'stage' | 'unstage' | 'discard' | 'stageHunk' | 'unstageHunk' | 'commit' | 'amend'
  | 'createBranch' | 'switch' | 'switchTag' | 'switchRemote' | 'renameBranch' | 'deleteBranch' | 'merge' | 'rebase'
  | 'cherryPick' | 'revert' | 'tag' | 'moveTag' | 'renameTag' | 'updateRemoteTag' | 'deleteRemoteTag' | 'deleteTag'
  | 'stash' | 'stashApply' | 'stashPop' | 'stashDrop'
  | 'addRemote' | 'editRemote' | 'editPushRemote' | 'removeRemote' | 'fetch' | 'pull' | 'pullMerge' | 'pullRebase'
  | 'publish' | 'push' | 'pushTag' | 'continue' | 'skip' | 'abort' | 'resolve' | 'ignore';
export type TagStatus = 'Pushed' | 'Not pushed' | 'Different on remote' | 'Partially pushed';
export interface CommitTags {
  subject: string;
  tags: { ref: string; object: string }[];
  sources: { ref: string; object: string; commit: string; signed: boolean }[];
}
export interface Action {
  expectedTag?: { commit: string; object: string };
  name: ActionName; change?: Change; changes?: Change[]; value?: string; secondary?: string; token?: string;
  hunk?: number; branch?: string; resolution?: 'current' | 'incoming' | 'delete' | 'edit';
  ignore?: IgnoreRequest;
}
/** A file that ignore patterns can be added to. `path` is relative to the worktree, or `local` for .git/info/exclude. */
export interface IgnoreTarget { path: string; folder: string; exists: boolean; local?: boolean }
export interface IgnoreRequest { target: string; patterns: string[]; untrack: boolean }
export interface IgnorePreview {
  /** Untracked files that the patterns would hide (at most `limit`). */
  hidden: string[]; hiddenCount: number;
  /** Selected tracked files the patterns match, which stay visible unless Git stops tracking them. */
  tracked: string[];
  /** Selected files the patterns do not match. */
  unmatched: string[];
  /** Other tracked files the patterns match, which Git keeps tracking. */
  otherTracked: number;
  /** Patterns already present in the target file. */
  existing: string[];
}
export const localIgnoreTarget = 'local';

/** Escapes a literal path segment so that Git ignore rules match only that text. */
export function escapeIgnore(text: string): string {
  const escaped = text.replace(/[\\*?[]/g, '\\$&').replace(/^[#!]/, '\\$&');
  const trailing = /( +)$/.exec(escaped)?.[1].length ?? 0;
  return trailing ? escaped.slice(0, -trailing) + '\\ '.repeat(trailing) : escaped;
}

const within = (folder: string, path: string) => folder ? path.slice(folder.length + 1) : path;
const parentFolder = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

/** The folders that contain every path, nearest first, up to (not including) `base`. */
export function sharedFolders(paths: string[], base: string): string[] {
  let common = paths.length ? parentFolder(paths[0]) : '';
  for (const path of paths) {
    while (common && !path.startsWith(common + '/')) common = parentFolder(common);
  }
  const folders: string[] = [];
  for (let folder = common; folder && folder !== base; folder = parentFolder(folder)) {
    if (!base || folder.startsWith(base + '/')) folders.push(folder);
  }
  return folders;
}

export type IgnoreKind = 'file' | 'name' | 'extension' | 'folder';
/** Suggested patterns for an ignore file in `base`, keyed by kind. Folder suggestions are listed nearest first. */
export function ignoreSuggestions(paths: string[], base: string) {
  const unique = (values: string[]) => [...new Set(values)];
  const names = unique(paths.map(path => path.slice(path.lastIndexOf('/') + 1)));
  const extensions = unique(names.map(name => /^.+\.([^.]+)$/.exec(name)?.[1] ?? ''));
  return {
    file: unique(paths.map(path => '/' + within(base, path).split('/').map(escapeIgnore).join('/'))),
    name: names.map(escapeIgnore),
    extension: extensions.length === 1 && extensions[0] ? ['*.' + escapeIgnore(extensions[0])] : [],
    folders: sharedFolders(paths, base).map(folder => '/' + within(base, folder).split('/').map(escapeIgnore).join('/') + '/'),
  };
}
/**
 * Where an agent action appears: the Agent menu, the merge or rebase bar, the commit form, each diff hunk, a conflicted
 * file, the Branch tab, or the Blast radius tab.
 */
export type AgentContext = 'menu' | 'operation' | 'commit' | 'hunk' | 'conflict' | 'branch' | 'blast';
/**
 * Values the app passes from where an action was started, such as the diff hunk or a chosen remote. `baseRef` is the full
 * ref of the branch chosen under Compared with.
 */
export const agentInputs = ['file', 'hunk', 'hunkLines', 'input', 'remote', 'baseRef'] as const;
export type AgentInputs = Partial<Record<typeof agentInputs[number], string>>;
/** A state the repository must be in before the action runs. */
export type AgentRequirement = 'clean' | 'staged' | 'conflicts' | 'noOperation' | 'remote';
export type AgentStep =
  /** Git arguments, run without a shell. `conflicts: 'allow'` continues when the command stops with conflicts. */
  | { git: string[]; conflicts?: 'allow' }
  /**
   * A prompt sent to the selected agent on standard input. `edit` lets the agent change files; `read` only answers.
   * `when: 'conflicts'` skips the step when no files are conflicted. `output: 'commitMessage'` fills the commit form, and
   * `output: 'blastRadius'` reads the reply as the JSON that draws the Blast radius graph. `output: 'cleanup'` finds merged
   * branches, asks the agent about the ones Git cannot decide on, and deletes the ones the user picks. It ends the action.
   * `commit: true` stages the resolved files and commits the merge, unless a conflict is left. It needs `when: 'conflicts'`.
   */
  | { agent: string; mode?: 'edit' | 'read'; when?: 'always' | 'conflicts'; output?: 'log' | 'commitMessage' | 'blastRadius' | 'cleanup'; commit?: boolean };
export interface AgentAction {
  name: string; description?: string; contexts: AgentContext[]; requires?: AgentRequirement[];
  /** A question to ask before the action runs. The answer fills `{input}`. */
  input?: string;
  /** Fixed values for template variables, for example `{ "base": "develop" }`. */
  variables?: Record<string, string>;
  steps: AgentStep[];
}
/** Shell commands that start an agent. The prompt arrives on standard input. */
export interface AgentCommand { name: string; edit: string; read: string }
export interface AgentCatalog {
  file: string;
  /** The agent that actions run: the one chosen in Settings, or else the first installed one. */
  agent: string;
  /** False when no agent was chosen in Settings and Git Warden picked one. */
  chosen: boolean;
  agents: { id: string; name: string; installed: boolean }[]; actions: AgentAction[]; error?: string;
}
/**
 * The conflicted sections of a file, each with a few lines around it, and their line ranges.
 * Returns undefined when the text has no conflict markers.
 */
export function conflictRegions(text: string, context = 3): { text: string; lines: string } | undefined {
  // A final line break ends the last line rather than starting another.
  const lines = text.replace(/\n$/, '').split('\n');
  const blocks: [number, number][] = [];
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].startsWith('<<<<<<<')) continue;
    const end = lines.findIndex((line, at) => at > index && line.startsWith('>>>>>>>'));
    if (end < 0) break;
    const from = Math.max(0, index - context), to = Math.min(lines.length - 1, end + context);
    const last = blocks.at(-1);
    if (last && from <= last[1] + 1) last[1] = to;
    else blocks.push([from, to]);
    index = end;
  }
  if (!blocks.length) return;
  return {
    text: blocks.map(([from, to]) => `@@ lines ${from + 1}–${to + 1} @@\n` + lines.slice(from, to + 1).join('\n')).join('\n'),
    lines: blocks.map(([from, to]) => `${from + 1}–${to + 1}`).join(', '),
  };
}

export interface AgentEvent { repo: string; kind: 'step' | 'output'; text: string }
export interface AgentResult {
  status: 'done' | 'failed' | 'canceled'; message: string; commitMessage?: string;
  /** The reply of the last agent step that only answers, shown in full. */
  answer?: string;
  /** Worktrees the action removed, so the window can drop what it saved for them. */
  removed?: { path: string; identity: string }[];
  /** True when Undo can return the branch to where it was before the action. */
  undo: boolean;
}

/** Whether any step uses `{remote}`, so the user can choose which remote it means. */
export const usesRemote = (action: AgentAction) =>
  action.steps.some(step => ('git' in step ? step.git : [step.agent]).some(text => text.includes('{remote}')));

/** Why an action cannot run in the repository's current state, or undefined when it can. */
export function agentBlocker(action: AgentAction, snapshot: Pick<Snapshot, 'changes' | 'operation' | 'remotes' | 'head'>): string | undefined {
  for (const requirement of action.requires ?? []) {
    if (requirement === 'clean' && snapshot.changes.some(item => item.area !== 'untracked')) return 'Commit or stash your changes first.';
    if (requirement === 'staged' && !snapshot.changes.some(item => item.area === 'staged')) return 'Stage some changes first.';
    if (requirement === 'conflicts' && !snapshot.changes.some(item => item.area === 'conflict')) return 'There are no conflicted files.';
    if (requirement === 'noOperation' && snapshot.operation) return `Finish or abort the ${snapshot.operation.kind} first.`;
    if (requirement === 'remote' && !snapshot.remotes.length) return 'Add a remote first.';
  }
}

/**
 * What the Blast radius graph measures: one hunk, one file, one commit, the current branch since it left the main
 * branch, every uncommitted change, or two revisions chosen in Compare revisions.
 */
export type BlastLevel = 'hunk' | 'file' | 'commit' | 'branch' | 'working' | 'range';
export interface BlastTarget {
  level: BlastLevel;
  /** For a file or hunk: the file, with the area it was selected in. */
  change?: Change;
  /** For a commit or two revisions, and for a file or hunk selected in History. */
  comparison?: Comparison;
  /** For a hunk: its header and lines, as the review pane shows them. */
  hunk?: string;
  /** For a branch: the remote whose main branch it is compared with, instead of the tracked one. */
  remote?: string;
  /** For a branch: the full ref of the branch it is compared with, instead of a main branch. */
  base?: string;
}
/** A file the agent says depends on the change. */
export interface BlastDependent { path: string; reason: string; lines: number }
/** What Git measured about a change, without asking the agent. */
export interface BlastMeasure {
  key: string; level: BlastLevel; scope: string;
  changedFiles: number; changedLines: number;
  totalFiles: number; totalLines: number;
}
/** The agent's estimate for one change, combined with what Git measured. */
export interface BlastResult {
  risk: number; summary: string; reasons: string[]; dependents: BlastDependent[];
  /** Lines in the changed files and the files that depend on them. Never less than the changed lines. */
  reachLines: number; reachFiles: number;
  agent: string; createdAt: number;
}
export interface BlastCacheStats { entries: number; bytes: number; limit: number }
export interface BlastView { measure: BlastMeasure; result?: BlastResult; cache: BlastCacheStats }
export interface BlastRun { view?: BlastView; run: AgentResult }

/** Names for risk scores, from 0–19 (very low) to 80–100 (high). */
export const riskBands = ['Very low', 'Low', 'Moderate', 'Elevated', 'High'] as const;
export function riskBand(score: number): number {
  return Math.max(0, Math.min(riskBands.length - 1, Math.floor(score / 20)));
}

export interface Settings { theme: Theme; recent: string[]; git?: string; gitVersion?: string; agent?: string }
export interface Workspace { paths: string[]; activePath: string | null; worktrees?: Record<string, string> }
/** The outcome of a `git-warden` command: the repository to show, a problem to report, or both. */
export interface Requested {
  repository?: Repository; error?: string;
  /** The branch review to show, once the repository is on `branch`. */
  view?: { branch: string; base?: string; focus?: BranchFocus };
}
export interface Progress { repo?: string; message: string }
export interface Credentials { id: string; prompt: string; secret: boolean }
export interface Confirmation {
  id: string; title: string; detail: string; button: string; enterConfirms: boolean;
  /** Items to pick from. The answer holds the ids of the checked ones. */
  choices?: ConfirmationChoice[];
}
export interface ConfirmationChoice {
  id: string; label: string; details: string[]; checked: boolean;
  /** The worktree this choice deletes. Unsaved drafts in it are named in the dialog and leave the choice unchecked. */
  worktree?: { path: string; identity: string };
}
export interface Warden {
  settings(): Promise<Settings>;
  workspace(): Promise<Workspace>;
  saveWorkspace(workspace: Workspace): Promise<void>;
  restoreTab(path: string): Promise<Repository | undefined>;
  theme(theme: Theme): Promise<Settings>;
  chooseGit(): Promise<Settings>;
  directory(): Promise<string | undefined>;
  open(path: string, mode: 'open' | 'init' | 'clone', source?: string): Promise<Repository | undefined>;
  close(repo: string): Promise<void>;
  /** Whether a `git-warden` command is waiting to be shown. */
  hasOpenRequest(): Promise<boolean>;
  /** Opens the next waiting command's repository and branch. Call `finishOpenRequest` once it is shown. */
  takeOpenRequest(): Promise<Requested | undefined>;
  finishOpenRequest(error?: string): Promise<void>;
  onOpenRequest(callback: () => void): () => void;
  worktrees(repo: string): Promise<WorktreeEntry[]>;
  createWorktree(repo: string, input: NewWorktree): Promise<string>;
  inspectRemoval(repo: string, path: string): Promise<Removal>;
  removeWorktree(repo: string, preview: Removal, deleteBranch: boolean): Promise<string | undefined>;
  changeCount(repo: string, path: string): Promise<number>;
  switchWorktree(repo: string, path: string): Promise<Repository | undefined>;
  snapshot(repo: string): Promise<Snapshot>;
  commitTags(repo: string, commit: string): Promise<CommitTags>;
  tagStatus(repo: string, remote: string, tags: CommitTags['tags']): Promise<Record<string, TagStatus>>;
  cancelRead(token: string): Promise<void>;
  diff(repo: string, change: Change, comparison?: Comparison, token?: string, line?: number): Promise<Diff>;
  branchReview(repo: string, options: BranchBase & { focus?: BranchFocus }, token?: string): Promise<BranchReview>;
  history(repo: string, path?: string, limit?: number, search?: HistorySearch, token?: string): Promise<Commit[]>;
  review(repo: string, target: string, base?: string, parent?: number, token?: string): Promise<Review>;
  searchChanges(repo: string, options: FindOptions, comparison?: Comparison, token?: string): Promise<FileMatch[]>;
  conflict(repo: string, change: Change, token?: string): Promise<Conflict>;
  ignoreTargets(repo: string, changes: Change[]): Promise<IgnoreTarget[]>;
  ignorePreview(repo: string, changes: Change[], request: IgnoreRequest): Promise<IgnorePreview>;
  action(repo: string, action: Action): Promise<void | false | string>;
  credential(id: string, answer?: string): Promise<void>;
  confirm(id: string, approved: boolean, chosen?: string[]): Promise<void>;
  onRefresh(callback: (repo?: string) => void): () => void;
  onProgress(callback: (progress: Progress) => void): () => void;
  onCredential(callback: (prompt: Credentials) => void): () => void;
  onConfirmation(callback: (prompt: Confirmation) => void): () => void;
  agentActions(): Promise<AgentCatalog>;
  chooseAgent(agent: string): Promise<Settings>;
  editAgentActions(): Promise<void>;
  /** Replaces the actions file with the built-in agents and actions after the user confirms. */
  resetAgentActions(): Promise<boolean>;
  runAgentAction(repo: string, name: string, inputs?: AgentInputs, grouped?: boolean): Promise<AgentResult>;
  cancelAgentAction(repo: string): Promise<void>;
  undoAgentAction(repo: string): Promise<boolean>;
  onAgentEvent(callback: (event: AgentEvent) => void): () => void;
  /** Returns the cached risk of the checked out branch, if there is one. */
  branchRisk(repo: string, base: BranchBase, token?: string): Promise<number | undefined>;
  /** Measures a change with Git and returns the cached agent estimate for it, if there is one. */
  blastRadius(repo: string, target: BlastTarget, token?: string): Promise<BlastView>;
  /** Asks the agent for a new estimate and caches it. */
  analyzeBlastRadius(repo: string, target: BlastTarget): Promise<BlastRun>;
}
