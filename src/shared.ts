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
  changes: Change[]; branches: string[]; refs: string[]; remotes: Remote[];
  pushTarget?: { remote: string; ref: string }; stashes: { id: string; subject: string }[];
  operation?: Operation;
}
export interface Commit {
  id: string; parents: string[]; author: string; date: string; refs: string; subject: string;
  lane: number; from: string[]; to: string[];
}
export interface Comparison { base?: string; target: string }
export interface Review { comparison: Comparison; changes: Change[]; message?: string }
export interface Hunk { header: string; lines: string[] }
export interface FindOptions { query: string; caseSensitive: boolean; regex: boolean }
export interface FileMatch { area: Area; path: string }
/** Searches history in Git: commit messages, author names and emails, or text a commit added or removed. */
export interface HistorySearch { kind: 'message' | 'author' | 'changes'; query: string }
export interface AudioVersion { kind: 'audio'; size: number; bytes: Uint8Array<ArrayBuffer>; mime: string; hash: string; text?: undefined }
export type Version = AudioVersion | {
  kind: 'missing' | 'text' | 'image' | 'binary' | 'lfs' | 'large'; size: number; text?: string; bytes?: Uint8Array;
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
  kind: 'text' | 'image' | 'audio' | 'binary';
  before: Version; after: Version; hunks: Hunk[]; token?: string; note?: string;
}
export interface Conflict { base: Version; current: Version; incoming: Version; result: Version }
export type ActionName =
  | 'stage' | 'unstage' | 'discard' | 'stageHunk' | 'unstageHunk' | 'commit' | 'amend'
  | 'createBranch' | 'switch' | 'renameBranch' | 'deleteBranch' | 'merge' | 'rebase'
  | 'cherryPick' | 'revert' | 'tag' | 'moveTag' | 'renameTag' | 'updateRemoteTag' | 'deleteRemoteTag' | 'deleteTag'
  | 'stash' | 'stashApply' | 'stashPop' | 'stashDrop'
  | 'addRemote' | 'editRemote' | 'editPushRemote' | 'removeRemote' | 'fetch' | 'pull' | 'pullMerge' | 'pullRebase'
  | 'publish' | 'push' | 'pushTag' | 'continue' | 'skip' | 'abort' | 'resolve';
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
}
export interface Settings { theme: Theme; recent: string[]; git?: string; gitVersion?: string }
export interface Workspace { paths: string[]; activePath: string | null; worktrees?: Record<string, string> }
export interface Progress { repo?: string; message: string }
export interface Credentials { id: string; prompt: string; secret: boolean }
export interface Confirmation { id: string; title: string; detail: string; button: string; enterConfirms: boolean }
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
  worktrees(repo: string): Promise<WorktreeEntry[]>;
  createWorktree(repo: string, input: NewWorktree): Promise<string>;
  inspectRemoval(repo: string, path: string): Promise<Removal>;
  removeWorktree(repo: string, preview: Removal, deleteBranch: boolean): Promise<string | undefined>;
  changeCount(repo: string, path: string): Promise<number>;
  switchWorktree(repo: string, path: string): Promise<Repository | undefined>;
  snapshot(repo: string): Promise<Snapshot>;
  commitTags(repo: string, commit: string): Promise<CommitTags>;
  tagStatus(repo: string, remote: string, tags: CommitTags['tags']): Promise<Record<string, TagStatus>>;
  diff(repo: string, change: Change, comparison?: Comparison): Promise<Diff>;
  history(repo: string, path?: string, limit?: number, search?: HistorySearch): Promise<Commit[]>;
  review(repo: string, target: string, base?: string, parent?: number): Promise<Review>;
  searchChanges(repo: string, options: FindOptions, comparison?: Comparison): Promise<FileMatch[]>;
  conflict(repo: string, change: Change): Promise<Conflict>;
  action(repo: string, action: Action): Promise<void | false | string>;
  credential(id: string, answer?: string): Promise<void>;
  confirm(id: string, approved: boolean): Promise<void>;
  onRefresh(callback: (repo?: string) => void): () => void;
  onProgress(callback: (progress: Progress) => void): () => void;
  onCredential(callback: (prompt: Credentials) => void): () => void;
  onConfirmation(callback: (prompt: Confirmation) => void): () => void;
}
