import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  Action, Change, Commit, Comparison, Conflict, Diff, FileMatch, FindOptions, HistorySearch, Hunk, Operation, Remote, Repository,
  Review, Snapshot, Version, NewWorktree, Removal, CommitTags, TagStatus, IgnorePreview, IgnoreRequest, IgnoreTarget,
} from '../shared';
import { audioMime, escapeIgnore, ignoreSuggestions, localIgnoreTarget, sharedFolders } from '../shared';
export { escapeIgnore, ignoreSuggestions, sharedFolders };
import { compile } from '../search';

const previewLimit = 24 * 1024 * 1024;
const imagePath = /\.(?:png|jpe?g|webp|gif|bmp)$/i;
const missing: Version = { kind: 'missing', size: 0 };
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const nul = (data: Buffer) => data.toString('utf8').split('\0').filter(Boolean);
const line = (data: Buffer) => data.toString('utf8').replace(/\r?\n$/, '');
const patchArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-indent-heuristic',
  '--src-prefix=a/', '--dst-prefix=b/', '--find-renames', '--unified=3', '--inter-hunk-context=0', '--patch'];
const searchLimit = 256 * 1024 * 1024;

export class GitError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

export function redact(value: string): string {
  return value.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1[credentials]@')
    .replace(/([?&](?:token|access_token|password|key|secret)=)[^&#\s]+/gi, '$1[redacted]');
}

interface RunOptions {
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  input?: string | Buffer;
  allowed?: number[];
  limit?: number;
  progress?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
}

export class Git {
  constructor(readonly executable = 'git', readonly environment: NodeJS.ProcessEnv = {}) {}

  run(cwd: string, args: string[], options: RunOptions = {}): Promise<Buffer> {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|CONFIG_COUNT|CONFIG_KEY_|CONFIG_VALUE_)/.test(key)) delete env[key];
    }
    return new Promise((accept, reject) => {
      options.signal?.throwIfAborted();
      const child = spawn(this.executable, ['--no-pager', ...args], {
        cwd, env: { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...this.environment, ...options.env },
        signal: options.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const chunks: Buffer[] = [];
      let size = 0, stderr = '', bounded = false;
      child.on('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT'
        ? new Error('Git could not start. Choose an installed Git executable in Settings.') : error));
      let partial = '';
      if (options.onLine) child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: Buffer | string) => {
        if (typeof chunk === 'string') {
          size += Buffer.byteLength(chunk);
          if (size > (options.limit ?? previewLimit)) {
            if (!bounded) { bounded = true; child.kill(); }
            return;
          }
          const lines = chunk.split('\n');
          lines[0] = partial + lines[0];
          partial = lines.pop()!;
          for (const value of lines) options.onLine!(value);
          return;
        }
        size += chunk.length;
        if (size <= (options.limit ?? previewLimit)) chunks.push(chunk);
        else if (!bounded) { bounded = true; child.kill(); }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        const output = redact(chunk.toString());
        stderr = (stderr + output).slice(-16_384);
        if (options.progress) {
          const last = output.split(/[\r\n]/).filter(Boolean).at(-1);
          if (last) options.progress(last);
        }
      });
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') reject(error);
      });
      child.stdin.end(options.input);
      child.on('close', code => {
        if (partial && !bounded) options.onLine?.(partial);
        if (bounded) reject(new Error('Git output is too large to preview.'));
        else if (code !== null && (code === 0 || options.allowed?.includes(code))) accept(Buffer.concat(chunks));
        else {
          const stdout = options.progress ? redact(Buffer.concat(chunks).toString().slice(-16_384)).trim() : '';
          reject(new GitError(code ?? -1, [stdout, stderr.trim()].filter(Boolean).join('\n') ||
            'Git stopped before completing the operation.'));
        }
      });
    });
  }

  async open(path: string): Promise<Worktree> {
    const root = await realpath(line(await this.run(path, ['rev-parse', '--show-toplevel'])));
    const gitPath = await realpath(line(await this.run(root, ['rev-parse', '--absolute-git-dir'])));
    const common = await realpath(line(await this.run(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])));
    return new Worktree(this, { id: root, path: root, name: basename(root), common }, gitPath, common);
  }
}

export function parseStatus(data: Buffer) {
  const result = { branch: '', head: undefined as string | undefined, upstream: undefined as string | undefined,
    ahead: 0, behind: 0, changes: [] as Change[] };
  const records = nul(data);
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.startsWith('# branch.head ')) result.branch = record.slice(14);
    if (record.startsWith('# branch.oid ') && oid.test(record.slice(13))) result.head = record.slice(13);
    if (record.startsWith('# branch.upstream ')) result.upstream = record.slice(18);
    if (record.startsWith('# branch.ab ')) {
      const [ahead, behind] = record.slice(12).split(' ');
      result.ahead = Number(ahead.slice(1));
      result.behind = Number(behind.slice(1));
    }
    if (record.startsWith('? ')) result.changes.push({ path: record.slice(2), status: '?', area: 'untracked' });
    if (record.startsWith('u ')) {
      result.changes.push({ path: record.split(' ').slice(10).join(' '), status: record.slice(2, 4), area: 'conflict' });
    }
    if (record.startsWith('1 ') || record.startsWith('2 ')) {
      const renamed = record.startsWith('2 ');
      const path = record.split(' ').slice(renamed ? 9 : 8).join(' ');
      const oldPath = renamed ? records[++index] : undefined;
      if (record[2] !== '.') result.changes.push({ path, oldPath: /[RC]/.test(record[2]) ? oldPath : undefined, status: record[2], area: 'staged' });
      if (record[3] !== '.') result.changes.push({ path, oldPath: /[RC]/.test(record[3]) ? oldPath : undefined, status: record[3], area: 'unstaged' });
    }
  }
  return result;
}

type BlobPair = { before: string; after: string; oldMode: string; mode: string };
interface ReviewIndex { comparison: Comparison; entries: Map<string, BlobPair> }

function parseChanges(data: Buffer, entries: Map<string, BlobPair>): Change[] {
  const fields = nul(data);
  const changes: Change[] = [];
  for (let index = 0; index < fields.length;) {
    const [oldMode, mode, before, after, status] = fields[index++].slice(1).split(' ');
    const first = fields[index++];
    const renamed = /^[RC]/.test(status);
    const path = renamed ? fields[index++] : first;
    entries.set(JSON.stringify([first, path]), { oldMode, mode, before, after });
    changes.push({ status, path, oldPath: renamed ? first : undefined, area: 'history' });
  }
  return changes;
}

/** Decodes a path that Git quoted C-style because it holds special or non-ASCII characters. */
export function unquotePath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) return value;
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  for (let index = 1; index < value.length - 1; index++) {
    const character = value[index];
    if (character !== '\\') { bytes.push(...Buffer.from(character)); continue; }
    const next = value[++index];
    if (/[0-7]/.test(next)) { bytes.push(parseInt(value.slice(index, index + 3), 8)); index += 2; }
    else bytes.push(escapes[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}

function patchPath(value: string, prefix: string): string | undefined {
  const path = unquotePath(value.replace(/\t$/, ''));
  if (path === '/dev/null') return undefined;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** Splits a multi-file patch into the hunks of each file, keyed by its new path (old path for deletions). */
export function patchFiles(patch: string): { path: string; hunks: Hunk[] }[] {
  const files: { from?: string; to?: string; hunks: Hunk[] }[] = [];
  for (const value of patch.replace(/\n$/, '').split('\n')) {
    if (/^diff --(?:git|cc|combined) /.test(value)) { files.push({ hunks: [] }); continue; }
    const current = files.at(-1);
    if (!current) continue;
    if (!current.hunks.length && value.startsWith('--- ')) current.from = patchPath(value.slice(4), 'a/');
    else if (!current.hunks.length && value.startsWith('+++ ')) current.to = patchPath(value.slice(4), 'b/');
    else if (value.startsWith('@@')) current.hunks.push({ header: value, lines: [] });
    else current.hunks.at(-1)?.lines.push(value);
  }
  return files.flatMap(({ from, to, hunks }) => {
    const path = to ?? from;
    return path !== undefined && hunks.length ? [{ path, hunks }] : [];
  });
}

export function splitPatch(patch: string): { prefix: string; hunks: Hunk[] } {
  const lines = patch.replace(/\n$/, '').split('\n');
  const first = lines.findIndex(value => value.startsWith('@@ '));
  if (first < 0) return { prefix: patch, hunks: [] };
  const hunks: Hunk[] = [];
  for (const value of lines.slice(first)) {
    if (value.startsWith('@@ ')) hunks.push({ header: value, lines: [] });
    else hunks.at(-1)?.lines.push(value);
  }
  return { prefix: lines.slice(0, first).join('\n') + '\n', hunks };
}

function version(data: Buffer, path: string): Version {
  if (data.subarray(0, 200).toString().startsWith('version https://git-lfs.github.com/spec/v1\n')) {
    return { kind: 'lfs', size: data.length };
  }
  if (imagePath.test(path)) return { kind: 'image', bytes: Uint8Array.from(data), size: data.length };
  const mime = audioMime(path);
  if (mime) return { kind: 'audio', mime, bytes: Uint8Array.from(data), size: data.length,
    hash: createHash('sha256').update(data).digest('hex') };
  const text = data.toString('utf8');
  return !data.includes(0) && Buffer.from(text).equals(data)
    ? { kind: 'text', text, size: data.length } : { kind: 'binary', size: data.length };
}

function checkPath(path: string): void {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes('\0') ||
    (sep === '\\' && /[\\:]/.test(path)) ||
    path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error('Invalid repository path.');
  }
}

function required(value?: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Enter a value to continue.');
  return value;
}

function argument(value?: string): string {
  const checked = required(value);
  if (checked.startsWith('-')) throw new Error('Git names cannot start with a dash.');
  return checked;
}

const ignorePreviewLimit = 200;

/** Checks ignore patterns typed or suggested in the dialog: one rule per line, no blank lines or comments. */
export function checkIgnorePatterns(patterns: unknown): string[] {
  if (!Array.isArray(patterns) || !patterns.length || patterns.length > 500) throw new Error('Enter at least one pattern.');
  return patterns.map(pattern => {
    if (typeof pattern !== 'string' || /[\r\n\0]/.test(pattern) || pattern.length > 4096) throw new Error('Enter one pattern per line.');
    if (!pattern.trim()) throw new Error('Remove the blank pattern lines.');
    if (pattern.startsWith('#')) throw new Error('Patterns cannot start with #. Escape it as \\#.');
    return pattern;
  });
}

/** Rewrites a rule from an ignore file in `folder` so it matches the same paths from the worktree root. */
export function rootIgnorePattern(pattern: string, folder: string): string {
  if (!folder) return pattern;
  const negate = pattern.startsWith('!') ? '!' : '';
  const body = pattern.slice(negate.length);
  const prefix = '/' + folder.split('/').map(escapeIgnore).join('/') + '/';
  const anchored = body.replace(/\/$/, '').includes('/');
  return negate + prefix + (anchored ? body.replace(/^\//, '') : '**/' + body);
}

/** Appends rules to ignore file text, keeping its line endings and skipping rules it already has. */
export function appendIgnore(text: string, patterns: string[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const existing = new Set(text.split(/\r?\n/));
  const added = [...new Set(patterns)].filter(pattern => !existing.has(pattern));
  if (!added.length) return text;
  const separator = text && !text.endsWith('\n') ? eol : '';
  return text + separator + added.join(eol) + eol;
}

function exactChange(a: Change, b: Change): boolean {
  return a.path === b.path && a.oldPath === b.oldPath && a.area === b.area && a.status === b.status;
}

export { checkPath, patchArgs };

export class Worktree {
  private readonly cache: { reviewIndex?: ReviewIndex } = {};
  private signal?: AbortSignal;

  /** A read gets its own signal while sharing immutable review metadata. */
  forRead(signal: AbortSignal): Worktree {
    const tree = new Worktree(this.git, this.repo, this.gitPath, this.common);
    Object.assign(tree, { cache: this.cache, signal });
    return tree;
  }

  constructor(readonly git: Git, readonly repo: Repository, readonly gitPath: string, readonly common: string) {}

  run(args: string[], options?: RunOptions) {
    return this.git.run(this.repo.path, ['--literal-pathspecs', '-c', 'color.ui=false', ...args], { ...options, signal: this.signal });
  }

  async worktrees() {
    const data = await this.run(['worktree', 'list', '--porcelain', '-z']);
    return data.toString('utf8').split('\0\0').flatMap((record, index) => {
      const [folder, ...fields] = record.split('\0');
      if (!folder.startsWith('worktree ') || fields.includes('bare')) return [];
      const branch = fields.find(field => field.startsWith('branch '))?.slice('branch refs/heads/'.length);
      const head = fields.find(field => field.startsWith('HEAD '))?.slice(5);
      return [{ path: resolve(folder.slice(9)), branch: branch ?? 'Detached HEAD ' + (head?.slice(0, 8) ?? ''), head,
        main: index === 0, locked: fields.some(field => field === 'locked' || field.startsWith('locked ')), detached: !branch }];
    });
  }

  async createWorktree({ path, branch, start }: NewWorktree) {
    if (!isAbsolute(path) || path.includes('\0')) throw new Error('Choose an absolute worktree folder.');
    const target = resolve(path);
    const parent = await realpath(resolve(target, '..'));
    const folder = join(parent, basename(target));
    const entries = await this.worktrees();
    if (entries.some(entry => entry.path === folder) || folder === this.common || folder.startsWith(this.common + sep)) {
      throw new Error('Choose a different folder outside the Git directory and existing worktree roots.');
    }
    const stats = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stats && (!stats.isDirectory() || (await readdir(folder)).length)) throw new Error('Choose a new or empty folder.');
    const name = argument(branch);
    if (line(await this.run(['check-ref-format', '--branch', name])) !== name) throw new Error('Enter a literal branch name.');
    if (entries.some(entry => entry.branch === name)) throw new Error('This branch is already open in a worktree.');
    if (start !== undefined) {
      const commit = await this.resolveRef(argument(start));
      await this.run(['worktree', 'add', '-b', name, '--', folder, commit]);
    } else {
      await this.run(['show-ref', '--verify', '--quiet', 'refs/heads/' + name]);
      await this.run(['worktree', 'add', '--', folder, name]);
    }
    return realpath(folder);
  }

  private async mergedInto(branch: string, head: string, main?: string) {
    if (!main) return false;
    const ref = 'refs/heads/' + branch;
    return (await this.resolveRef(ref)) === head &&
      line(await this.run(['merge-base', head, main], { allowed: [1] })) === head;
  }

  async inspectRemoval(path: string, identity: string): Promise<Removal> {
    const entries = await this.worktrees();
    const entry = entries.find(item => item.path === path);
    if (!entry || entry.main || entry.locked || entries.some(item => item.path.startsWith(path + sep))) {
      throw new Error('Only unlocked linked worktrees without nested worktrees can be removed.');
    }
    const target = await this.git.open(path);
    if (target.repo.path !== path || target.common !== this.common || target.gitPath === this.common) {
      throw new Error('The worktree no longer belongs to this repository.');
    }
    const data = await target.run(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all',
      '--ignored=matching', '--ignore-submodules=none'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
    const status = parseStatus(data);
    if (status.changes.length || await target.operation()) {
      throw new Error('Finish any Git operation and commit, stash or discard all changes before removing this worktree.');
    }
    const main = entries.find(item => item.main);
    const mainPath = main?.path;
    const mainHead = main?.head && !/^0+$/.test(main.head) ? main.head : undefined;
    const merged = !!status.head && !entry.detached && await this.mergedInto(entry.branch, status.head, mainHead);
    return { path, identity, branch: entry.branch, detached: entry.detached, mainPath, head: status.head, merged,
      ignored: nul(data).filter(item => item.startsWith('! ')).map(item => item.slice(2)),
      fingerprint: createHash('sha256').update(data).update(target.gitPath).digest('hex') };
  }

  async removeWorktree(preview: Removal, identity: string, deleteBranch: boolean) {
    const current = await this.inspectRemoval(preview.path, identity);
    if (current.path === this.repo.path || current.identity !== preview.identity || current.branch !== preview.branch ||
        current.fingerprint !== preview.fingerprint || (deleteBranch && !current.merged)) {
      throw new Error('The worktree or its branch changed. Review the removal again.');
    }
    await this.run(['worktree', 'remove', '--', current.path]);
    if (deleteBranch) {
      try {
        if (await this.resolveRef('refs/heads/' + current.branch) !== current.head) throw new Error('The branch changed.');
        await this.run(['branch', '-d', '--', current.branch]);
      } catch (error) {
        return 'Worktree removed. Branch ' + current.branch + ' was kept. ' + (error as Error).message;
      }
    }
  }

  async changeCount() {
    return new Set((await this.status()).changes.map(change => change.path)).size;
  }

  async status() {
    return parseStatus(await this.run(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { env: { GIT_OPTIONAL_LOCKS: '0' } }));
  }

  async operation(): Promise<Operation | undefined> {
    for (const [file, kind, canSkip] of [
      ['rebase-merge', 'rebase', true], ['rebase-apply/rebasing', 'rebase', true], ['MERGE_HEAD', 'merge', false],
      ['CHERRY_PICK_HEAD', 'cherry-pick', true], ['REVERT_HEAD', 'revert', true],
    ] as const) {
      if (await lstat(join(this.gitPath, file)).catch(() => undefined)) return { kind, canSkip };
    }
  }

  private async configuration(key: string) {
    return line(await this.run(['config', '--get', key], { allowed: [1] })) || undefined;
  }

  private async remotes(): Promise<Remote[]> {
    const names = line(await this.run(['remote'])).split('\n').filter(Boolean);
    return Promise.all(names.map(async name => ({
      name,
      fetch: line(await this.run(['remote', 'get-url', '--', name], { allowed: [2, 128] })),
      push: line(await this.run(['remote', 'get-url', '--push', '--', name], { allowed: [2, 128] })),
    })));
  }

  private async configuredRemote(value?: string) {
    const remote = argument(value);
    if (!(await this.remotes()).some(item => item.name === remote)) throw new Error('Choose a configured remote.');
    return remote;
  }

  /** The branch on `remote` that matches a local branch: its upstream there, or the branch with the same name. */
  private async remoteBranch(branch: string, remote: string) {
    const [upstreamRemote, merge] = await Promise.all([
      this.configuration('branch.' + branch + '.remote'), this.configuration('branch.' + branch + '.merge'),
    ]);
    return remote === upstreamRemote && merge?.startsWith('refs/heads/') ? merge : 'refs/heads/' + branch;
  }

  private async destinations() {
    const data = await this.run(['config', '-z', '--get-regexp',
      '^(branch\\..*\\.(remote|merge|pushremote)|remote\\.pushdefault)$'], { allowed: [1] });
    const values = new Map<string, string>();
    for (const field of nul(data)) {
      const split = field.indexOf('\n');
      if (split >= 0) values.set(field.slice(0, split), field.slice(split + 1));
    }
    return values;
  }

  private async destination(branch: string, remotes: Remote[], config?: Map<string, string>): Promise<Snapshot['pushTarget']> {
    if (!branch || branch === '(detached)') return;
    const values = config ?? await this.destinations();
    const prefix = 'branch.' + branch + '.';
    const pushRemote = values.get(prefix + 'pushremote');
    const defaultRemote = values.get('remote.pushdefault');
    const upstreamRemote = values.get(prefix + 'remote');
    const merge = values.get(prefix + 'merge');
    const remote = pushRemote ?? defaultRemote ?? upstreamRemote ??
      (remotes.length === 1 ? remotes[0].name : remotes.find(item => item.name === 'origin')?.name);
    if (remote && remotes.some(item => item.name === remote)) {
      return { remote, ref: remote === upstreamRemote && merge?.startsWith('refs/heads/') ? merge : 'refs/heads/' + branch };
    }
  }

  private async remoteSummary(): Promise<Remote[]> {
    const rows = line(await this.run(['remote', '-v']));
    if (!rows) return [];
    const result = new Map<string, Remote>();
    for (const row of rows.split('\n')) {
      const match = /^([^\t]+)\t(.*) \((fetch|push)\)$/.exec(row);
      // Older Git versions and partial clones can add extra annotations.
      if (!match) return this.remotes();
      const [, name, url, kind] = match;
      const item = result.get(name) ?? { name, fetch: '', push: '' };
      if (kind === 'fetch') item.fetch ||= url;
      else item.push ||= url;
      result.set(name, item);
    }
    return [...result.values()];
  }

  async snapshot(): Promise<Snapshot> {
    const [status, refs, rawRemotes, stashes, operation, config] = await Promise.all([
      this.status(), this.run(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', 'refs/heads', 'refs/remotes', 'refs/tags']),
      this.remoteSummary(), this.run(['stash', 'list', '--format=%gd%x00%gs%x00']), this.operation(), this.destinations(),
    ]);
    const refNames = line(refs).split('\n').map(row => row.split('\0')[0]).filter(ref => ref && !(ref.startsWith('refs/remotes/') && ref.endsWith('/HEAD')));
    const fields = nul(stashes).map((field, index) => index % 2 === 0 ? field.trim() : field);
    return {
      repo: this.repo, ...status, operation, refsVersion: createHash('sha256').update(refs).digest('hex'),
      branches: refNames.filter(ref => ref.startsWith('refs/heads/')).map(ref => ref.slice(11)), refs: refNames,
      remotes: rawRemotes.map(remote => ({ ...remote, fetch: redact(remote.fetch), push: redact(remote.push) })),
      pushTarget: await this.destination(status.branch, rawRemotes, config),
      stashes: fields.filter((field, index) => index % 2 === 0 && field).map((id, index) => ({ id, subject: fields[index * 2 + 1] })),
    };
  }

  private async gitFile(path: string) {
    checkPath(path);
    const target = resolve(this.repo.path, path);
    const parent = await realpath(resolve(target, '..')).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (parent !== undefined) {
      const within = relative(this.repo.path, parent);
      if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) throw new Error('File is outside this worktree.');
    }
    return target;
  }

  private async working(path: string): Promise<Version> {
    const target = await this.gitFile(path);
    const stats = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (!stats) return missing;
    if (stats.isSymbolicLink()) {
      const text = await readlink(target);
      return { kind: 'text', text, size: Buffer.byteLength(text) };
    }
    if (!stats.isFile()) return { kind: 'binary', size: 0 };
    if (stats.size > previewLimit) return { kind: 'large', size: stats.size };
    return version(await readFile(target, { signal: this.signal }), path);
  }

  private async blob(spec: string, path: string): Promise<Version> {
    checkPath(path);
    const info = line(await this.run(['cat-file', '--batch-check=%(objecttype) %(objectsize)'], { input: spec + '\n' }));
    // Batch input is line-oriented. Address filenames containing line breaks through their object ID.
    if (info.endsWith(' missing')) return missing;
    const [type, rawSize] = info.split(' ');
    const size = Number(rawSize) || 0;
    if (type !== 'blob') return { kind: 'binary', size };
    if (size > previewLimit) return { kind: 'large', size };
    return version(await this.run(['cat-file', 'blob', spec]), path);
  }

  private async entry(ref: string | undefined, path: string, stage = 0): Promise<Version> {
    checkPath(path);
    if (ref === undefined && stage < 0) return missing;
    const record = ref
      ? nul(await this.run(['ls-tree', '-z', ref, '--', path])).find(item => item.slice(item.indexOf('\t') + 1) === path)
      : nul(await this.run(['ls-files', '--stage', '-z', '--', path])).find(item => {
        const [meta, ...name] = item.split('\t');
        return name.join('\t') === path && meta.split(' ')[2] === String(stage);
      });
    if (!record) return missing;
    const [mode, second, third] = record.slice(0, record.indexOf('\t')).split(' ');
    if (mode === '160000') return { kind: 'binary', size: 0 };
    const spec = ref ? third : second;
    const value = await this.blob(spec, mode === '120000' ? path + '.symlink' : path);
    return value;
  }

  async commitTags(commit: string): Promise<CommitTags> {
    if (!oid.test(commit)) throw new Error('Choose a commit.');
    const format = '%(refname) %(objectname) %(objecttype) %(*objectname) %(*objecttype) %(if)%(contents:signature)%(then)signed%(end)';
    const [subject, refs] = await Promise.all([
      this.run(['show', '-s', '--no-show-signature', '--format=%s', commit, '--']),
      this.run(['for-each-ref', '--format=' + format, '--sort=refname', 'refs/tags']),
    ]);
    const result: CommitTags = { subject: line(subject), tags: [], sources: [] };
    for (const row of line(refs).split('\n')) {
      const [ref, object, type, peeled, targetType, signature] = row.split(' ');
      const target = type === 'commit' ? object : targetType === 'commit' ? peeled : undefined;
      if (target === commit) result.tags.push({ ref, object });
      else if (target) result.sources.push({ ref, object, commit: target, signed: type === 'tag' && !!signature });
    }
    return result;
  }

  private async pushUrls(remote: string) {
    return line(await this.run(['remote', 'get-url', '--push', '--all', '--', argument(remote)])).split('\n');
  }

  async tagStatus(remote: string, tags: CommitTags['tags']): Promise<Record<string, TagStatus>> {
    const urls = await this.pushUrls(remote);
    const targets = await Promise.all(urls.map(async url => {
      // Background checks can use saved credentials but should never open a sign-in dialog.
      const output = await this.run(['ls-remote', '--tags', '--refs', '--', url], {
        env: { GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' },
      });
      const refs = new Map<string, string>();
      for (const row of line(output).split('\n')) {
        const [object, ref] = row.split('\t');
        if (ref) refs.set(ref, object);
      }
      return refs;
    }));
    const statuses: Record<string, TagStatus> = {};
    for (const { ref, object } of tags) {
      const found = targets.map(target => target.get(ref)).filter(Boolean);
      statuses[ref] = found.some(id => id !== object) ? 'Different on remote'
        : !found.length ? 'Not pushed' : found.length === targets.length ? 'Pushed' : 'Partially pushed';
    }
    return statuses;
  }

  private async checkedTag(action: Action) {
    const ref = argument(action.value);
    const expected = action.expectedTag;
    if (!ref.startsWith('refs/tags/') || !expected || !oid.test(expected.object) || !oid.test(expected.commit)) {
      throw new Error('Choose a local tag.');
    }
    if (line(await this.run(['show-ref', '--verify', '--hash', ref])) !== expected.object ||
        await this.resolveRef(expected.object) !== expected.commit) {
      throw new Error('The tag changed. Review the tag list and try again.');
    }
    return { ref, object: expected.object, commit: expected.commit };
  }

  private async annotation(object: string, commit: string) {
    if (object === commit) return;
    const raw = await this.run(['cat-file', 'tag', object]);
    if (!raw.subarray(0, 100).toString().startsWith('object ' + commit + '\ntype commit\n')) {
      throw new Error('Only tags pointing directly to a commit can be moved.');
    }
    const separator = raw.indexOf('\n\n');
    if (separator < 0) throw new Error('Cannot read the tag annotation.');
    const message = raw.subarray(separator + 2);
    if (/^-----BEGIN (?:PGP SIGNATURE|PGP MESSAGE|SSH SIGNATURE|SIGNED MESSAGE)-----/m.test(message.toString())) {
      throw new Error('Signed tags cannot be moved.');
    }
    return message;
  }

  private async moveTag(action: Action) {
    const { ref, object, commit } = await this.checkedTag(action);
    const target = argument(action.secondary);
    if (!oid.test(target) || target === commit || await this.resolveRef(target) !== target) {
      throw new Error('Choose a different destination commit.');
    }
    const message = await this.annotation(object, commit);
    let next = target;
    if (message) {
      const tagger = line(await this.run(['var', 'GIT_COMMITTER_IDENT']));
      const header = Buffer.from(`object ${target}\ntype commit\ntag ${ref.slice('refs/tags/'.length)}\ntagger ${tagger}\n\n`);
      next = line(await this.run(['mktag'], { input: Buffer.concat([header, message]) }));
    }
    await this.run(['update-ref', '--no-deref', ref, next, object]);
  }

  async updateRemoteTag(action: Action, confirm: (detail: string) => Promise<boolean>) {
    const { ref, object, commit } = await this.checkedTag(action);
    const deleting = action.name === 'deleteRemoteTag';
    if (!deleting) await this.annotation(object, commit);
    const next = deleting ? '' : object;
    const remote = argument(action.secondary);
    const urls = await this.pushUrls(remote);
    // Keep URLs with credentials out of the renderer and target exactly one push URL per lease.
    const plans = [];
    for (const url of urls) {
      const alias = 'warden-' + randomUUID();
      const env = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'remote.' + alias + '.url',
        GIT_CONFIG_VALUE_0: url, GIT_CONFIG_KEY_1: 'remote.' + alias + '.pushurl', GIT_CONFIG_VALUE_1: url };
      const rows = line(await this.run(['ls-remote', '--tags', '--', alias, ref, ref + '^{}'], { env }));
      const refs = new Map(rows.split('\n').map(row => {
        const [id, name] = row.split('\t');
        return [name, id];
      }));
      const old = refs.get(ref) ?? '';
      const prior = refs.get(ref + '^{}') ?? old;
      if (old && (!oid.test(old) || !oid.test(prior))) throw new Error('Invalid remote tag.');
      if (!deleting && old && old !== prior && old !== object) {
        // Inspect an unfamiliar annotation without creating local tags or updating FETCH_HEAD.
        if (!(await this.run(['cat-file', '-t', old], { allowed: [128] })).length) {
          await this.run(['fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--', alias, ref], { env });
        }
        await this.annotation(old, prior);
      }
      const label = redact(url);
      const change = old === object ? 'Already current' : !old ? 'Create' : 'Replace';
      const describe = (id: string, tag: string) => id === tag ? id.slice(0, 12) : `${id.slice(0, 12)} (tag ${tag.slice(0, 12)})`;
      const detail = deleting
        ? `${label}\n${old ? 'Delete ' + describe(prior, old) + (old !== object ? ' (different from local)' : '') : 'Already absent'}`
        : `${label}\n${change}: ${describe(prior, old) || 'absent'} → ${describe(commit, object)}`;
      plans.push({ alias, env, old, label, detail });
    }
    const name = ref.slice('refs/tags/'.length);
    if (deleting && plans.every(plan => !plan.old)) return `${name} is already absent from ${remote}.`;
    const heading = deleting ? `Delete ${name} from ${remote}? Your local tag will be kept.` : `Tag ${name} on ${remote}`;
    const summary = heading + '\n\n' + plans.map(plan => plan.detail).join('\n\n');
    if (!await confirm(summary)) return false;
    await this.checkedTag(action);
    if (JSON.stringify(await this.pushUrls(remote)) !== JSON.stringify(urls)) {
      throw new Error('Push destinations changed. Review them again.');
    }
    const results = [];
    for (const { alias, env, old, label } of plans) {
      if (old === next) {
        results.push(label + (deleting ? ': Already absent' : ': Already current'));
        continue;
      }
      try {
        await this.run(['push', '--no-follow-tags', '--recurse-submodules=no', '--force-with-lease=' + ref + ':' + old,
          '--', alias, next + ':' + ref], { env });
        results.push(label + (deleting ? ': Deleted' : ': Updated'));
      } catch (failure) {
        results.push(label + ': Failed. ' + (failure instanceof Error ? failure.message : 'Check the remote.'));
      }
    }
    return results.join('\n');
  }

  private async resolveRef(name: string): Promise<string> {
    const resolved = line(await this.run(['rev-parse', '--verify', '--end-of-options', name + '^{commit}']));
    if (!oid.test(resolved)) throw new Error('Could not resolve the selected revision.');
    return resolved;
  }

  async review(target: string, base?: string, parent = 0): Promise<Review> {
    const tip = await this.resolveRef(target);
    const bases = line(await this.run(['show', '-s', '--format=%P', tip])).split(' ').filter(Boolean);
    if (!Number.isInteger(parent) || parent < 0 || (parent > 0 && parent >= bases.length)) throw new Error('Parent is unavailable.');
    const baseline = base ? await this.resolveRef(base) : bases[parent];
    const emptyTree = baseline ?? line(await this.run(['hash-object', '-t', 'tree', '--stdin'], { input: '' }));
    const [changes, message] = await Promise.all([
      this.run(['diff', '--raw', '--no-abbrev', '-z', '--find-renames', emptyTree, tip, '--']),
      this.run(['show', '-s', '--format=%B', tip]),
    ]);
    const comparison = { base: baseline, target: tip };
    const entries = new Map<string, BlobPair>();
    const files = parseChanges(changes, entries);
    this.cache.reviewIndex = { comparison, entries };
    return { comparison, changes: files, message: line(message) };
  }

  async history(path?: string, limit = 150, search?: HistorySearch): Promise<Commit[]> {
    if (path !== undefined) checkPath(path);
    const args = ['log', '--topo-order', '-z', '--format=%H%x00%P%x00%an%x00%aI%x00%D%x00%s',
      '-n', String(Math.max(1, Math.min(1000, Math.trunc(limit) || 150)))];
    const query = search?.query.trim();
    if (search && query) {
      if (query.includes('\0') || query.includes('\n')) throw new Error('Search text cannot contain line breaks.');
      // Plain text, ignoring case. -S finds commits that change how often the text occurs, so it was added or removed.
      if (search.kind === 'message') args.push('--regexp-ignore-case', '--fixed-strings', '--grep=' + query);
      else if (search.kind === 'author') args.push('--regexp-ignore-case', '--fixed-strings', '--author=' + query);
      else if (search.kind === 'changes') args.push('--regexp-ignore-case', '-S' + query);
      else throw new Error('Unknown history search.');
    }
    if (path) args.push('--follow');
    args.push('HEAD', '--');
    if (path) args.push(path);
    const log = await this.run(args).catch(async error => {
      if (error instanceof GitError && error.code === 128 &&
          !(await this.run(['rev-parse', '--verify', '--quiet', 'HEAD'], { allowed: [1] })).length) return Buffer.alloc(0);
      throw error;
    });
    const records = log.toString('utf8').split('\0');
    const commits: Commit[] = [];
    let lanes: string[] = [];
    for (let index = 0; index + 5 < records.length; index += 6) {
      const [id, parentsRaw, author, date, refs, subject] = records.slice(index, index + 6);
      const parents = parentsRaw.split(' ').filter(Boolean);
      if (!lanes.includes(id)) lanes.push(id);
      const lane = lanes.indexOf(id);
      const from = [...lanes];
      lanes.splice(lane, 1, ...parents.filter(parent => !lanes.includes(parent)));
      commits.push({ id, parents, author, date, refs, subject, lane, from, to: [...lanes] });
    }
    return commits;
  }

  async patch(change: Change, comparison?: Comparison): Promise<string> {
    const paths = [change.oldPath, change.path].filter((path): path is string => path !== undefined);
    const args = [...patchArgs];
    if (change.area === 'untracked') {
      return (await this.run([...args, '--no-index', '--', '/dev/null', change.path], { allowed: [1] })).toString();
    }
    if (comparison) {
      const base = comparison.base ?? line(await this.run(['hash-object', '-t', 'tree', '--stdin'], { input: '' }));
      args.push(base, comparison.target);
    } else if (change.area === 'staged') args.push('--cached');
    return (await this.run([...args, '--', ...paths])).toString();
  }

  /** Files whose diff, as the review pane shows it, contains a match. File names are matched in the renderer. */
  async searchChanges(options: FindOptions, input?: Comparison): Promise<FileMatch[]> {
    const { pattern, error } = compile(options);
    if (error) throw new Error('Invalid pattern: ' + error);
    if (!pattern) return [];
    const matches: FileMatch[] = [];
    const test = (text: string) => {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        if (match[0].length) return true;
        pattern.lastIndex++;
      }
      return false;
    };
    const scan = async (args: string[], area: FileMatch['area']) => {
      let path: string | undefined, hunk = false, found = false;
      const onLine = (line: string) => {
        if (line.startsWith('diff --')) { path = undefined; hunk = found = false; return; }
        if (found) return;
        if (!hunk && line.startsWith('--- ')) path = patchPath(line.slice(4), 'a/');
        else if (!hunk && line.startsWith('+++ ')) path = patchPath(line.slice(4), 'b/') ?? path;
        else {
          if (line.startsWith('@@')) hunk = true;
          if (hunk && path && test(/^[+ -]/.test(line) ? line.slice(1) : line)) {
            matches.push({ area, path });
            found = true;
          }
        }
      };
      try { await this.run(args, { limit: searchLimit, onLine }); }
      catch (error) {
        if (error instanceof Error && error.message === 'Git output is too large to preview.') {
          throw new Error('These changes are too large to search.');
        }
        throw error;
      }
    };
    if (input) {
      const comparison = await this.comparison(input);
      const base = comparison.base ?? line(await this.run(['hash-object', '-t', 'tree', '--stdin'], { input: '' }));
      await scan([...patchArgs, base, comparison.target], 'history');
      return matches;
    }
    const [status] = await Promise.all([this.status(), scan(patchArgs, 'unstaged'), scan([...patchArgs, '--cached'], 'staged')]);
    for (const { area, path } of status.changes) {
      if (area !== 'untracked') continue;
      this.signal?.throwIfAborted();
      const value = await this.working(path).catch(() => missing);
      if (value.kind !== 'text' || !value.text) continue;
      const text = value.text;
      let count = 0, found = false;
      for (let start = 0; start < text.length;) {
        const end = text.indexOf('\n', start);
        count++;
        if (test(text.slice(start, end < 0 ? undefined : end))) { found = true; break; }
        start = end < 0 ? text.length : end + 1;
      }
      if (found || test('@@ -0,0 +1' + (count === 1 ? '' : ',' + count) + ' @@') ||
          (!text.endsWith('\n') && test('\\ No newline at end of file'))) matches.push({ area, path });
    }
    return matches;
  }

  /** Checks that both revisions are commit IDs and that they exist. */
  async comparison(value: Comparison): Promise<Comparison> {
    if (!oid.test(value.target) || (value.base !== undefined && !oid.test(value.base))) throw new Error('Invalid comparison.');
    return { target: await this.resolveRef(value.target), base: value.base ? await this.resolveRef(value.base) : undefined };
  }

  /** Use only IDs from the last Git review. Never accept blob IDs from the renderer. */
  private async reviewVersions(pair: BlobPair, previous: string, path: string): Promise<[Version, Version]> {
    const result: [Version, Version] = [missing, missing];
    const sides = [
      { id: pair.before, mode: pair.oldMode, path: previous, index: 0 },
      { id: pair.after, mode: pair.mode, path, index: 1 },
    ].filter(side => {
      if (side.mode === '160000') result[side.index] = { kind: 'binary', size: 0 };
      return side.mode !== '160000' && side.mode !== '000000';
    });
    if (!sides.length) return result;
    const info = line(await this.run(['cat-file', '--batch-check=%(objectsize)'], {
      input: sides.map(side => side.id + '\n').join(''),
    })).split('\n');
    const small = sides.filter((side, index) => {
      const size = Number(info[index]);
      if (!Number.isSafeInteger(size)) throw new Error('Could not read the reviewed blob.');
      if (size <= previewLimit) return true;
      result[side.index] = { kind: 'large', size };
      return false;
    });
    if (!small.length) return result;
    const data = await this.run(['cat-file', '--batch'], {
      input: small.map(side => side.id + '\n').join(''), limit: previewLimit * small.length + 256,
    });
    let offset = 0;
    for (const side of small) {
      const end = data.indexOf(10, offset);
      const [id, type, size] = data.toString('ascii', offset, end).split(' ');
      if (id !== side.id || type !== 'blob' || end + 1 + Number(size) >= data.length) throw new Error('Incomplete blob data.');
      offset = end + 1;
      result[side.index] = version(data.subarray(offset, offset + Number(size)), side.mode === '120000' ? side.path + '.symlink' : side.path);
      offset += Number(size) + 1;
    }
    return result;
  }

  async diff(change: Change, input?: Comparison): Promise<Diff> {
    checkPath(change.path);
    if (change.oldPath !== undefined) checkPath(change.oldPath);
    if (input && change.area !== 'history') throw new Error('Invalid comparison view.');
    const previous = change.oldPath ?? change.path;
    const index = this.cache.reviewIndex;
    const blobs = input && index && input.base === index.comparison.base && input.target === index.comparison.target
      ? index.entries.get(JSON.stringify([previous, change.path])) : undefined;
    const comparison = blobs ? index!.comparison : input ? await this.comparison(input) : undefined;
    let pair: Promise<Version>[] = [];
    switch (change.area) {
      case 'history':
        if (!comparison) throw new Error('Select a comparison.');
        if (!blobs) pair = [this.entry(comparison.base, previous, -1), this.entry(comparison.target, change.path)];
        break;
      case 'staged': {
        const { head } = await this.status();
        pair = [this.entry(head, previous, -1), this.entry(undefined, change.path)];
        break;
      }
      case 'unstaged': pair = [this.entry(undefined, previous), this.working(change.path)]; break;
      case 'untracked': pair = [Promise.resolve(missing), this.working(change.path)]; break;
      default: throw new Error('Select a file to review.');
    }
    const [before, after] = blobs ? await this.reviewVersions(blobs, previous, change.path) : await Promise.all(pair);
    const kinds = [before.kind, after.kind];
    const unavailableAudio = (value: Version, path: string) =>
      (value.kind === 'lfs' || value.kind === 'large') && audioMime(path);
    if (kinds.includes('audio') || unavailableAudio(before, previous) || unavailableAudio(after, change.path)) {
      return { kind: 'audio', before, after, hunks: [] };
    }
    if (kinds.includes('image') && kinds.every(kind => kind === 'image' || kind === 'missing')) {
      return { kind: 'image', before, after, hunks: [] };
    }
    if (kinds.includes('lfs')) return { kind: 'binary', before, after, hunks: [], note: 'Git LFS pointer' };
    if (kinds.includes('large')) return { kind: 'binary', before, after, hunks: [], note: 'File exceeds the 24 MiB preview limit.' };
    if (kinds.every(kind => kind === 'text' || kind === 'missing')) {
      const patch = await this.patch(change, comparison);
      const { hunks } = splitPatch(patch);
      const partial = !comparison && change.area !== 'untracked' && !change.oldPath && change.status === 'M';
      const token = partial ? this.patchToken(patch, before, after) : undefined;
      return { kind: 'text', before: { ...before, text: undefined }, after: { ...after, text: undefined }, hunks, token };
    }
    return { kind: 'binary', before, after, hunks: [], note: 'Visual preview unavailable for these file versions.' };
  }

  private patchToken(patch: string, before: Version, after: Version): string {
    return createHash('sha256').update(JSON.stringify([patch, before.kind, before.text, after.kind, after.text])).digest('hex');
  }

  async conflict(change: Change): Promise<Conflict> {
    checkPath(change.path);
    const [base, current, incoming, result] = await Promise.all([
      this.entry(undefined, change.path, 1), this.entry(undefined, change.path, 2),
      this.entry(undefined, change.path, 3), this.working(change.path),
    ]);
    return { base, current, incoming, result };
  }

  /** Checks a selection against the current status and returns its unique paths and the ones Git tracks. */
  private async ignoreSelection(selected?: Change[]) {
    if (!Array.isArray(selected) || !selected.length) throw new Error('Select a file first.');
    const { changes } = await this.status();
    const paths = new Set<string>();
    const tracked = new Set<string>();
    for (const item of selected) {
      checkPath(item.path);
      if (!changes.some(current => exactChange(current, item))) throw new Error('The selected files changed on disk. Review the refreshed changes.');
      if (item.area !== 'staged' && item.area !== 'unstaged' && item.area !== 'untracked') throw new Error('Resolve conflicts before ignoring these files.');
      paths.add(item.path);
      if (item.area !== 'untracked') tracked.add(item.path);
    }
    return { paths: [...paths], tracked: [...tracked], changes };
  }

  /** The ignore files that may hold rules for every selected path: the root .gitignore, nested ones that exist, and the local exclude file. */
  async ignoreTargets(selected: Change[]): Promise<IgnoreTarget[]> {
    const { paths } = await this.ignoreSelection(selected);
    const root = await this.ignoreFileStats('.gitignore').catch(() => undefined);
    const targets: IgnoreTarget[] = [{ path: '.gitignore', folder: '', exists: !!root }];
    for (const folder of sharedFolders(paths, '').reverse()) {
      const path = folder + '/.gitignore';
      if ((await this.ignoreFileStats(path).catch(() => undefined))?.isFile()) targets.push({ path, folder, exists: true });
    }
    targets.push({ path: localIgnoreTarget, folder: '', exists: true, local: true });
    return targets;
  }

  private async ignoreFileStats(path: string) {
    const stats = await lstat(await this.gitFile(path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (stats && !stats.isFile()) throw new Error(`${path} is not a regular file.`);
    return stats;
  }

  private async ignoreFile(selected: Change[], request: IgnoreRequest) {
    if (!request || typeof request.target !== 'string') throw new Error('Choose where to save the patterns.');
    const target = (await this.ignoreTargets(selected)).find(item => item.path === request.target);
    if (!target) throw new Error('Choose an ignore file in a folder that contains every selected file.');
    if (target.local) {
      const file = resolve(this.repo.path, line(await this.run(['rev-parse', '--git-path', 'info/exclude'])));
      if ((await lstat(file).catch(() => undefined))?.isSymbolicLink()) throw new Error('The local exclude file is a symbolic link.');
      return { target, file };
    }
    await this.ignoreFileStats(target.path);
    return { target, file: await this.gitFile(target.path) };
  }

  async ignorePreview(selected: Change[], request: IgnoreRequest): Promise<IgnorePreview> {
    const patterns = checkIgnorePatterns(request?.patterns);
    const { paths, tracked, changes } = await this.ignoreSelection(selected);
    const { target, file } = await this.ignoreFile(selected, request);
    const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    const lines = new Set(text.split(/\r?\n/));
    const folder = await mkdtemp(join(tmpdir(), 'warden-ignore-'));
    try {
      // Rules in core.excludesFile lose to every other ignore file, so a path only reports
      // this file as its source when the new rules decide it.
      const rules = join(folder, 'exclude');
      await writeFile(rules, patterns.map(pattern => rootIgnorePattern(pattern, target.folder)).join('\n') + '\n');
      const untracked = changes.filter(item => item.area === 'untracked').map(item => item.path);
      const index = nul(await this.run(['ls-files', '-z'], { limit: searchLimit }));
      const candidates = [...new Set([...untracked, ...index])];
      const data = candidates.length ? await this.git.run(this.repo.path,
        ['-c', 'core.excludesFile=' + rules, 'check-ignore', '-v', '-z', '--stdin', '--no-index'],
        { input: candidates.join('\0') + '\0', allowed: [1], limit: searchLimit }) : Buffer.alloc(0);
      const fields = data.toString('utf8').split('\0');
      const matched = new Set<string>();
      for (let item = 0; item + 3 < fields.length; item += 4) {
        // A line the target already has decides the match from that file instead.
        const source = fields[item], pattern = fields[item + 2];
        const ours = source === rules || (resolve(this.repo.path, source) === file && patterns.includes(pattern));
        if (ours && !pattern.startsWith('!')) matched.add(fields[item + 3]);
      }
      const hidden = untracked.filter(path => matched.has(path));
      return {
        hidden: hidden.slice(0, ignorePreviewLimit), hiddenCount: hidden.length,
        tracked: tracked.filter(path => matched.has(path)),
        unmatched: paths.filter(path => !matched.has(path)),
        otherTracked: index.filter(path => matched.has(path) && !tracked.includes(path)).length,
        existing: patterns.filter(pattern => lines.has(pattern)),
      };
    } finally { await rm(folder, { recursive: true, force: true }); }
  }

  private async ignore(selected: Change[] | undefined, request: IgnoreRequest | undefined, run: (args: string[], options?: RunOptions) => Promise<Buffer>) {
    if (!selected || !request) throw new Error('Select a file first.');
    const patterns = checkIgnorePatterns(request.patterns);
    const preview = await this.ignorePreview(selected, request);
    const { file } = await this.ignoreFile(selected, request);
    const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    const next = appendIgnore(text, patterns);
    if (next !== text) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, next);
    }
    if (request.untrack === true && preview.tracked.length) {
      await run(['rm', '--cached', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'],
        { input: preview.tracked.join('\0') + '\0' });
    }
  }

  async action(action: Action, progress?: (message: string) => void): Promise<void> {
    const { name, change, value, secondary } = action;
    const run = (args: string[], options?: RunOptions) => this.run(args, { progress, ...options });
    if (action.changes !== undefined && name !== 'stage' && name !== 'unstage' && name !== 'discard' && name !== 'ignore') {
      throw new Error('This action applies to one file.');
    }
    switch (name) {
      case 'stage': case 'unstage': case 'discard': {
        const selected = action.changes ?? (change ? [change] : []);
        if (!Array.isArray(selected) || !selected.length) throw new Error('Select a file first.');
        const { changes, head } = await this.status();
        const matches = new Map(changes.map(item => [JSON.stringify([item.area, item.path]), item]));
        const paths = new Set<string>();
        const deletions = new Set<string>();
        for (const item of selected) {
          checkPath(item.path);
          if (item.oldPath !== undefined) checkPath(item.oldPath);
          const current = matches.get(JSON.stringify([item.area, item.path]));
          if (!current || !exactChange(current, item)) throw new Error('The selected files changed on disk. Review the refreshed changes.');
          const eligible = name === 'stage' ? item.area === 'unstaged' || item.area === 'untracked'
            : name === 'unstage' ? item.area === 'staged'
            : item.area === 'unstaged' || item.area === 'untracked';
          if (!eligible) throw new Error('This action is unavailable for the selected files.');
          if (item.oldPath && name === 'discard') throw new Error('Stage or restore this rename using Git before discarding it.');
          if (item.oldPath && item.status === 'R') paths.add(item.oldPath);
          if (name === 'discard' && item.area === 'untracked') deletions.add(item.path);
          else paths.add(item.path);
        }
        const filesToDelete: string[] = [];
        for (const path of deletions) {
          const file = await this.gitFile(path);
          if ((await lstat(file)).isDirectory()) throw new Error('Open the nested repository separately to manage its files.');
          filesToDelete.push(file);
        }
        if (name === 'discard') {
          for (const path of paths) {
            const target = await this.gitFile(path);
            const stats = await lstat(target).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error;
              return undefined;
            });
            if (stats?.isDirectory()) throw new Error(`Move the directory at ${path} before restoring the file.`);
          }
        }
        const args = name === 'stage' ? ['add', '-A']
          : name === 'unstage' ? head ? ['restore', '--staged'] : ['rm', '--cached', '--force']
          : ['restore', '--worktree', '--no-recurse-submodules'];
        if (paths.size) {
          await run([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: [...paths].join('\0') + '\0' });
        }
        for (const file of filesToDelete) await unlink(file);
        return;
      }
      case 'stageHunk': case 'unstageHunk': case 'resolve': {
        if (!change) throw new Error('Select a file first.');
        checkPath(change.path);
        if (change.oldPath !== undefined) checkPath(change.oldPath);
        const { changes, head } = await this.status();
        if (!changes.some(item => exactChange(item, change))) throw new Error('This file changed on disk. Review the refreshed changes.');
        const path = change.path;
        if ((name === 'stageHunk' && change.area === 'unstaged') || (name === 'unstageHunk' && change.area === 'staged')) {
          if (change.oldPath || change.status !== 'M') throw new Error('Select a modified text file.');
          const [patch, before, after] = await Promise.all([
            this.patch(change), this.entry(name === 'stageHunk' ? undefined : head, path, name === 'stageHunk' ? 0 : -1),
            name === 'stageHunk' ? this.working(path) : this.entry(undefined, path),
          ]);
          const { prefix, hunks } = splitPatch(patch);
          const part = action.hunk === undefined ? undefined : hunks[action.hunk];
          if (!part || !action.token || action.token !== this.patchToken(patch, before, after)) {
            throw new Error('This diff changed on disk. Review the refreshed hunk.');
          }
          const args = ['apply', '--cached', '--whitespace=nowarn', ...(name === 'unstageHunk' ? ['--reverse'] : []), '-'];
          // A standalone hunk uses its original offset on both sides.
          const header = part.header.replace(/^(@@ -)(\d+)(,\d+)? \+(\d+)(,\d+)?/, (_all, start, oldLine, oldCount, newLine, newCount) => {
            const offset = name === 'stageHunk' ? oldLine : newLine;
            return start + offset + (oldCount ?? '') + ' +' + offset + (newCount ?? '');
          });
          const contentOnly = prefix.replace(/^(?:old|new) mode [0-7]+\n/gm, '');
          await run(args, { input: contentOnly + [header, ...part.lines].join('\n') + '\n' }); return;
        }
        if (name === 'resolve' && change.area === 'conflict') {
          const result = await this.conflict(change);
          if (action.resolution === 'delete') { await run(['rm', '--force', '--', path]); return; }
          if (action.resolution === 'edit') {
            if ([result.base, result.current, result.incoming, result.result].some(item => item.kind !== 'text' && item.kind !== 'missing')) {
              throw new Error('Choose a file version for binary conflicts.');
            }
            if (typeof value !== 'string') throw new Error('Enter the resolved file contents.');
            const file = await this.gitFile(path);
            if ((await lstat(file).catch(() => undefined))?.isSymbolicLink()) throw new Error('Choose a file version for symbolic links.');
            await writeFile(file, value);
          } else if (action.resolution === 'current' || action.resolution === 'incoming') {
            if (result[action.resolution].kind === 'missing') { await run(['rm', '--force', '--', path]); return; }
            await run(['checkout', action.resolution === 'current' ? '--ours' : '--theirs', '--', path]);
          } else throw new Error('Choose a conflict resolution.');
          await run(['add', '--', path]); return;
        }
        throw new Error('This action is unavailable for the selected file.');
      }
      case 'ignore': return this.ignore(action.changes, action.ignore, run);
      case 'commit': await run(['commit', '-m', required(value)]); return;
      case 'amend': await run(['commit', '--amend', ...(value?.trim() ? ['-m', value] : ['--no-edit'])]); return;
      case 'createBranch': {
        const branch = argument(value);
        await run(['check-ref-format', '--branch', branch]);
        await run(['switch', '-c', branch, ...(secondary ? [await this.resolveRef(secondary)] : [])]); return;
      }
      case 'switch': await run(['switch', '--', argument(value)]); return;
      case 'switchTag': {
        // A tag is not a branch, so its commit is checked out with a detached HEAD.
        const ref = argument(value);
        if (!ref.startsWith('refs/tags/')) throw new Error('Choose a local tag.');
        await run(['switch', '--detach', '--', ref]); return;
      }
      case 'renameBranch': await run(['branch', '-m', '--', argument(value), argument(secondary)]); return;
      case 'deleteBranch': await run(['branch', '-d', '--', argument(value)]); return;
      case 'merge': await run(['merge', '--no-edit', '--', argument(value)]); return;
      case 'rebase': await run(['rebase', '--', argument(value)]); return;
      case 'cherryPick': case 'revert': {
        const id = await this.resolveRef(argument(value));
        if (secondary !== undefined && !/^[1-9][0-9]*$/.test(secondary)) throw new Error('Select a valid mainline parent.');
        const args = name === 'cherryPick' ? ['cherry-pick'] : ['revert', '--no-edit'];
        await run([...args, ...(secondary ? ['-m', secondary] : []), '--', id]); return;
      }
      case 'tag': await run(['tag', '--', argument(value), ...(secondary ? [await this.resolveRef(secondary)] : [])]); return;
      case 'moveTag': return this.moveTag(action);
      case 'renameTag': {
        const { ref, object } = await this.checkedTag(action);
        const next = 'refs/tags/' + argument(secondary);
        if (next === ref) throw new Error('Choose a different tag name.');
        await run(['check-ref-format', next]).catch((error) => {
          if (error instanceof GitError && error.code === 1) throw new Error('Enter a valid Git tag name.');
          throw error;
        });
        // Keep the exact tag object, including any signature. Both ref changes must succeed together.
        await run(['update-ref', '--no-deref', '--stdin', '-z'], {
          input: `create ${next}\0${object}\0delete ${ref}\0${object}\0`,
        });
        return;
      }
      case 'deleteTag': case 'pushTag': {
        const ref = argument(value);
        if (!ref.startsWith('refs/tags/')) throw new Error('Choose a local tag.');
        const expected = action.expectedTag;
        if (expected || name === 'deleteTag') {
          const checked = await this.checkedTag(action);
          if (name === 'deleteTag') {
            await run(['update-ref', '--no-deref', '-d', ref, checked.object]);
            return;
          }
        } else {
          await run(['show-ref', '--verify', '--quiet', ref]);
        }
        const remote = await this.configuredRemote(secondary);
        await run(['push', '--progress', '--no-follow-tags', '--', remote, (expected?.object ?? ref) + ':' + ref]);
        return;
      }
      case 'stash': await run(['stash', 'push', '--include-untracked', ...(value?.trim() ? ['-m', value] : [])]); return;
      case 'stashApply': case 'stashPop': case 'stashDrop':
        if (!/^stash@\{\d+\}$/.test(value ?? '')) throw new Error('Select a stash.');
        await run(['stash', { stashApply: 'apply', stashPop: 'pop', stashDrop: 'drop' }[name], '--', value!]); return;
      case 'addRemote': await run(['remote', 'add', '--', argument(value), required(secondary)]); return;
      case 'editRemote': case 'editPushRemote':
        await run(['remote', 'set-url', ...(name === 'editPushRemote' ? ['--push'] : []), '--', argument(value), required(secondary)]); return;
      case 'removeRemote': await run(['remote', 'remove', '--', argument(value)]); return;
      case 'fetch': await run(['fetch', '--progress', ...(value ? ['--', await this.configuredRemote(value)] : ['--all'])]); return;
      case 'pull': case 'pullMerge': case 'pullRebase': {
        const source: string[] = [];
        if (value) {
          const { branch } = await this.status();
          if (branch === '(detached)') throw new Error('Switch to a local branch first.');
          if (action.branch && action.branch !== branch) throw new Error('The active branch changed. Review the refreshed branch information.');
          const remote = await this.configuredRemote(value);
          source.push('--', remote, await this.remoteBranch(branch, remote));
        }
        const flags = { pull: ['--ff-only', '--no-rebase'], pullMerge: ['--no-rebase', '--no-edit'], pullRebase: ['--rebase'] }[name];
        await run(['pull', '--progress', ...flags, ...source]); return;
      }
      case 'push': case 'publish': {
        const { branch, head, upstream } = await this.status();
        const remotes = await this.remotes();
        if (!head || branch === '(detached)') throw new Error('Switch to a local branch with a commit first.');
        if (action.branch && action.branch !== branch) throw new Error('The active branch changed. Review the refreshed branch information.');
        // A push without a branch on the remote is an explicit choice of remote, not the usual destination.
        const chosen = name === 'push' && value && !secondary;
        const target = name === 'publish' && value ? { remote: argument(value), ref: 'refs/heads/' + branch }
          : chosen ? { remote: argument(value), ref: await this.remoteBranch(branch, argument(value)) }
          : await this.destination(branch, remotes);
        if (!target || !remotes.some(remote => remote.name === target.remote)) throw new Error('Choose a configured remote.');
        if (name === 'push' && !chosen && (!upstream || value !== target.remote || secondary !== target.ref)) {
          throw new Error('The push destination changed. Review the refreshed branch information.');
        }
        await run(['push', '--progress', ...(name === 'publish' ? ['--set-upstream'] : []),
          '--', target.remote, 'refs/heads/' + branch + ':' + target.ref]); return;
      }
      case 'continue': case 'skip': case 'abort': {
        const operation = await this.operation();
        if (!operation || (name === 'skip' && !operation.canSkip)) throw new Error('There is no matching Git operation.');
        await run([operation.kind, '--' + name], { env: { GIT_EDITOR: 'true' } }); return;
      }
      default: throw new Error('Unknown Git action.');
    }
  }
}
