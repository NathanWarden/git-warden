export type Theme = 'dark' | 'light' | 'system';
export type Area = 'unstaged' | 'staged' | 'untracked' | 'conflict' | 'history';
export interface Change { path: string; oldPath?: string; status: string; area: Area }
export interface Repository { id: string; path: string; name: string }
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
export interface Version { text?: string; bytes?: Uint8Array; size: number; kind: 'missing' | 'text' | 'image' | 'binary' | 'lfs' | 'large' }
export interface Diff {
  kind: 'text' | 'image' | 'binary';
  before: Version; after: Version; hunks: Hunk[]; token?: string; note?: string;
}
export interface Conflict { base: Version; current: Version; incoming: Version; result: Version }
export type ActionName =
  | 'stage' | 'unstage' | 'discard' | 'stageHunk' | 'unstageHunk' | 'commit' | 'amend'
  | 'createBranch' | 'switch' | 'renameBranch' | 'deleteBranch' | 'merge' | 'rebase'
  | 'cherryPick' | 'revert' | 'tag' | 'stash' | 'stashApply' | 'stashPop' | 'stashDrop'
  | 'addRemote' | 'editRemote' | 'editPushRemote' | 'removeRemote' | 'fetch' | 'pull' | 'pullMerge' | 'pullRebase'
  | 'publish' | 'push' | 'continue' | 'skip' | 'abort' | 'resolve';
export interface Action {
  name: ActionName; change?: Change; value?: string; secondary?: string; token?: string;
  hunk?: number; branch?: string; resolution?: 'current' | 'incoming' | 'delete' | 'edit';
}
export interface Settings { theme: Theme; recent: string[]; git?: string; gitVersion?: string }
export interface Progress { repo?: string; message: string }
export interface Credentials { id: string; prompt: string; secret: boolean }
export interface Warden {
  settings(): Promise<Settings>;
  theme(theme: Theme): Promise<Settings>;
  chooseGit(): Promise<Settings>;
  directory(): Promise<string | undefined>;
  open(path: string, mode: 'open' | 'init' | 'clone', source?: string): Promise<Repository | undefined>;
  close(repo: string): Promise<void>;
  snapshot(repo: string): Promise<Snapshot>;
  diff(repo: string, change: Change, comparison?: Comparison): Promise<Diff>;
  history(repo: string, path?: string, limit?: number): Promise<Commit[]>;
  review(repo: string, target: string, base?: string, parent?: number): Promise<Review>;
  conflict(repo: string, change: Change): Promise<Conflict>;
  action(repo: string, action: Action): Promise<void>;
  credential(id: string, answer?: string): Promise<void>;
  onRefresh(callback: (repo?: string) => void): () => void;
  onProgress(callback: (progress: Progress) => void): () => void;
  onCredential(callback: (prompt: Credentials) => void): () => void;
}
