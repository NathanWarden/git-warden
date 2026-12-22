import { createHash } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkPath, patchArgs, patchFiles } from './git';
import type { Worktree } from './git';
import type { BlastCacheStats, BlastDependent, BlastLevel, BlastMeasure, BlastResult, BlastTarget, Change, Comparison } from '../shared';

/**
 * The most the Blast radius cache may hold before it drops its oldest graphs. It applies to memory and disk alike:
 * the disk copy holds the same graphs, and each file is smaller than the memory estimate for it.
 */
export const blastCacheLimit = 100 * 1024 ** 2;
const levels: BlastLevel[] = ['hunk', 'file', 'commit', 'branch', 'working', 'range'];
const diffLimit = 120_000;
const hunkLimit = 400_000;
const untrackedLimit = 2000;
const untrackedReadLimit = 4 * 1024 * 1024;
const dependentLimit = 2000;

/**
 * Estimates how much memory a cached value takes: its JSON size times 1.5, which covers the object and string
 * overhead that V8 adds for results like these.
 */
export const estimateSize = (value: unknown) => Math.ceil(Buffer.byteLength(JSON.stringify(value)) * 1.5);

/** A cache that drops the oldest entries, in the order they were added, once their total size passes `limit`. */
export class FifoCache<T> {
  private entries = new Map<string, { value: T; size: number }>();
  bytes = 0;
  constructor(readonly limit: number, readonly measure: (value: T) => number = estimateSize) {}

  get(key: string): T | undefined { return this.entries.get(key)?.value; }

  /** Adds an entry as the newest. Returns the keys dropped to make room, including `key` if it alone is too large. */
  set(key: string, value: T): string[] {
    this.delete(key);
    const size = this.measure(value);
    if (size > this.limit) return [key];
    this.entries.set(key, { value, size });
    this.bytes += size;
    const dropped: string[] = [];
    for (const [oldest, entry] of this.entries) {
      if (this.bytes <= this.limit) break;
      this.entries.delete(oldest);
      this.bytes -= entry.size;
      dropped.push(oldest);
    }
    return dropped;
  }

  delete(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.size;
  }

  stats(): BlastCacheStats { return { entries: this.entries.size, bytes: this.bytes, limit: this.limit }; }
}

/**
 * A FifoCache with a copy on disk, one JSON file per entry, so entries survive a restart. The files are read once,
 * oldest first, the first time the cache is used. A file that cannot be read or fails `valid` is deleted. If the disk
 * cannot be written, the cache keeps working in memory.
 */
export class DiskFifoCache<T> {
  private memory: FifoCache<T>;
  private loading?: Promise<void>;
  private sequence = 0;
  constructor(readonly folder: string, limit: number, readonly valid: (value: unknown) => value is T,
    measure: (value: T) => number = estimateSize) {
    this.memory = new FifoCache(limit, measure);
  }

  private file(key: string) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Invalid cache key.');
    return join(this.folder, key + '.json');
  }

  private async remove(keys: string[]) {
    await Promise.all(keys.map(key => rm(this.file(key), { force: true }).catch(() => {})));
  }

  /** Reads the files on disk into memory, once. */
  ready(): Promise<void> {
    return this.loading ??= (async () => {
      await mkdir(this.folder, { recursive: true });
      const found: { key: string; order: number; value: T }[] = [];
      const broken: string[] = [];
      for (const name of await readdir(this.folder)) {
        const key = /^([0-9a-f]{64})\.json$/.exec(name)?.[1];
        if (!key) {
          if (name.endsWith('.tmp')) await rm(join(this.folder, name), { force: true }).catch(() => {});
          continue;
        }
        try {
          const data = JSON.parse(await readFile(join(this.folder, name), 'utf8'));
          if (typeof data?.order !== 'number' || !this.valid(data.value)) throw new Error('Invalid entry.');
          found.push({ key, order: data.order, value: data.value });
        } catch { broken.push(key); }
      }
      found.sort((a, b) => a.order - b.order);
      const dropped = found.flatMap(entry => this.memory.set(entry.key, entry.value));
      this.sequence = found.at(-1)?.order ?? 0;
      await this.remove([...broken, ...dropped]);
    })().catch(error => { console.warn('Could not read the Blast radius cache:', error); });
  }

  async get(key: string): Promise<T | undefined> {
    await this.ready();
    return this.memory.get(key);
  }

  async set(key: string, value: T) {
    const target = this.file(key);
    await this.ready();
    const dropped = this.memory.set(key, value);
    await this.remove(dropped);
    if (dropped.includes(key)) return;
    // Later entries always sort after earlier ones, even when the clock moves back.
    const order = this.sequence = Math.max(Date.now(), this.sequence + 1);
    try {
      await writeFile(target + '.tmp', JSON.stringify({ order, value }), { mode: 0o600 });
      await rename(target + '.tmp', target);
      // The entry may have been dropped by a newer one while it was being written.
      if (this.memory.get(key) !== value) await this.remove([key]);
    } catch (error) { console.warn('Could not save a Blast radius graph:', error); }
  }

  stats(): BlastCacheStats { return this.memory.stats(); }
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
/** Whether a value read from disk has the shape of a Blast radius result. */
export function isBlastResult(value: unknown): value is BlastResult {
  const item = value as BlastResult;
  return typeof item === 'object' && item !== null && isCount(item.risk) && item.risk <= 100 && isText(item.summary) &&
    Array.isArray(item.reasons) && item.reasons.every(isText) && Array.isArray(item.dependents) &&
    item.dependents.every(entry => typeof entry === 'object' && entry !== null && isText(entry.path) && isText(entry.reason) && isCount(entry.lines)) &&
    isCount(item.reachLines) && isCount(item.reachFiles) && isText(item.agent) && isCount(item.createdAt);
}

const line = (data: Buffer) => data.toString('utf8').trim();
const short = (id?: string) => id ? id.slice(0, 8) : 'the empty tree';
const hash = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const plural = (count: number, word: string) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

/** Lines Git counts as text in each tracked file of the working tree, so the graph can compare a change with it. */
export interface Codebase { lines: Map<string, number>; totalLines: number; totalFiles: number }
interface Counts { value: Promise<Codebase>; timer?: NodeJS.Timeout; signal?: AbortSignal }
const codebases = new WeakMap<Worktree['repo'], Counts>();

export function forgetCodebase(tree: Worktree) {
  clearTimeout(codebases.get(tree.repo)?.timer);
  codebases.delete(tree.repo);
}

export function codebase(tree: Worktree): Promise<Codebase> {
  const key = tree.repo;
  const cached = codebases.get(key);
  // Reuse completed counts, but never make an agent depend on a cancelable UI request.
  if (cached && (!cached.signal || cached.signal === tree.signal)) return cached.value;
  const lines = new Map<string, number>();
  let totalLines = 0;
  const value = tree.run(['grep', '-z', '-I', '-c', '-e', ''], {
    allowed: [1], limit: 256 * 1024 * 1024,
    onLine(entry) {
      const split = entry.lastIndexOf('\0');
      if (split < 0) return;
      const count = Number(entry.slice(split + 1));
      if (!Number.isFinite(count)) return;
      lines.set(entry.slice(0, split), count);
      totalLines += count;
    },
  }).then(() => ({ lines, totalLines, totalFiles: lines.size }));
  const counts: Counts = { value, signal: tree.signal };
  codebases.set(key, counts);
  const expire = () => { if (codebases.get(key) === counts) codebases.delete(key); };
  value.then(() => {
    counts.signal = undefined;
    if (codebases.get(key) === counts) counts.timer = setTimeout(expire, 10_000).unref();
  }, expire);
  return value;
}

/** Counts the added and removed lines of each file in a patch. */
export function patchLines(patch: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of patchFiles(patch)) {
    const changed = file.hunks.reduce((total, hunk) =>
      total + hunk.lines.filter(text => text.startsWith('+') || text.startsWith('-')).length, 0);
    counts.set(file.path, (counts.get(file.path) ?? 0) + changed);
  }
  return counts;
}

/** The main branch to compare the current branch with: the default branch of the chosen or tracked remote, or a local one. */
async function mainBranch(tree: Worktree, branch: string, chosen?: string): Promise<{ name: string; ref: string }> {
  const remotes = line(await tree.run(['remote'])).split('\n').filter(Boolean);
  if (chosen !== undefined && !remotes.includes(chosen)) throw new Error('Choose a configured remote.');
  const tracked = line(await tree.run(['config', '--get', `branch.${branch}.remote`], { allowed: [1] }));
  const remote = chosen ?? remotes.find(item => item === tracked) ?? remotes.find(item => item === 'origin') ?? remotes[0];
  const refs = line(await tree.run(['for-each-ref', '--format=%(refname)', 'refs/remotes/', 'refs/heads/'])).split('\n');
  if (remote) {
    const head = line(await tree.run(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], { allowed: [1, 128] }));
    if (head.startsWith(remote + '/')) return { name: head, ref: `refs/remotes/${head}` };
    for (const candidate of ['main', 'master', 'trunk', 'develop']) {
      if (refs.includes(`refs/remotes/${remote}/${candidate}`)) return { name: `${remote}/${candidate}`, ref: `refs/remotes/${remote}/${candidate}` };
    }
  }
  if (chosen !== undefined) throw new Error(`Could not find the main branch of ${chosen}. Fetch from ${chosen} first.`);
  for (const candidate of ['main', 'master', 'trunk', 'develop']) {
    if (refs.includes(`refs/heads/${candidate}`)) return { name: candidate, ref: `refs/heads/${candidate}` };
  }
  throw new Error('Could not find the main branch to compare with.');
}

/** The branch badge only needs the two commit IDs used to key a saved graph. */
export async function branchKey(tree: Worktree, remote: string | undefined, salt: string) {
  const branch = line(await tree.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowed: [1] }));
  if (!branch) return;
  const main = await mainBranch(tree, branch, remote);
  const head = line(await tree.run(['rev-parse', '--verify', 'HEAD']));
  const fork = line(await tree.run(['merge-base', head, main.ref], { allowed: [1] }));
  if (fork && fork !== head) return hash(1, 'branch', [fork, head], salt);
}

/** Reads an untracked file to count its lines, or returns undefined when it is binary or too large to read. */
async function untrackedText(path: string): Promise<{ lines: number; hash: string } | undefined> {
  const file = await open(path, 'r').catch(() => undefined);
  if (!file) return;
  try {
    const { size } = await file.stat();
    if (size > untrackedReadLimit) return;
    const data = Buffer.alloc(size);
    await file.read(data, 0, size, 0);
    if (data.includes(0)) return;
    const text = data.toString('utf8');
    const lines = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
    return { lines, hash: createHash('sha256').update(data).digest('hex') };
  } finally { await file.close(); }
}

/** What was measured, plus what the agent needs: the diff and a list of the changed files. */
export interface Measurement { measure: BlastMeasure; changed: Map<string, number>; diff: string; files: string }

function checkChange(value: unknown): Change {
  const change = value as Change;
  if (typeof change !== 'object' || change === null || typeof change.path !== 'string' ||
      !['unstaged', 'staged', 'untracked', 'history'].includes(change.area)) throw new Error('Select a file first.');
  checkPath(change.path);
  if (change.oldPath !== undefined) checkPath(change.oldPath);
  return { path: change.path, oldPath: change.oldPath, status: String(change.status ?? 'M'), area: change.area };
}

/** Measures a change with Git. `salt` names the agent and prompt, so a change in either gives a different key. */
export async function measure(tree: Worktree, target: BlastTarget, salt: string): Promise<Measurement> {
  if (typeof target !== 'object' || target === null || !levels.includes(target.level)) throw new Error('Choose what to measure.');
  const { level } = target;
  const [base, status] = await Promise.all([codebase(tree), tree.status()]);
  const empty = async () => line(await tree.run(['hash-object', '-t', 'tree', '--stdin'], { input: '' }));
  const range = async (value?: Comparison) => {
    if (!value || typeof value.target !== 'string') throw new Error('Select a commit first.');
    return tree.comparison({ target: value.target, base: value.base });
  };
  const diffBetween = async (from: string | undefined, to: string) =>
    (await tree.run([...patchArgs, from ?? await empty(), to], { limit: 64 * 1024 * 1024 })).toString('utf8');

  let patch = '';
  let identity: unknown;
  let scope: string;
  const untracked: { path: string; lines: number }[] = [];

  if (level === 'hunk' || level === 'file') {
    const change = checkChange(target.change);
    const comparison = change.area === 'history' ? await range(target.comparison) : undefined;
    const where = comparison ? `in ${short(comparison.target)}` : change.area === 'staged' ? 'staged' : 'uncommitted';
    if (level === 'hunk') {
      if (typeof target.hunk !== 'string' || !target.hunk.startsWith('@@') || target.hunk.length > hunkLimit) {
        throw new Error('Choose Blast radius on a hunk first.');
      }
      const [, start = '1', count = '1'] = /\+(\d+)(?:,(\d+))?/.exec(target.hunk) ?? [];
      const last = Number(start) + Math.max(Number(count), 1) - 1;
      patch = `diff --git a/${change.path} b/${change.path}\n--- a/${change.oldPath ?? change.path}\n+++ b/${change.path}\n${target.hunk}\n`;
      scope = `${change.path} lines ${start}${last > Number(start) ? '–' + last : ''} (${where})`;
      identity = [change, comparison, target.hunk];
    } else {
      patch = await tree.patch(change, comparison);
      scope = `${change.path} (${where})`;
      identity = [change, comparison, hash(patch)];
    }
  } else if (level === 'commit' || level === 'range') {
    const comparison = await range(target.comparison);
    patch = await diffBetween(comparison.base, comparison.target);
    if (level === 'commit') {
      scope = 'commit ' + line(await tree.run(['show', '-s', '--format=%h %s', comparison.target]));
    } else scope = `the changes from ${short(comparison.base)} to ${short(comparison.target)}`;
    identity = [comparison.base, comparison.target];
  } else if (level === 'branch') {
    const { branch, head } = status;
    if (!head) throw new Error('Make a commit first.');
    if (!branch || branch === '(detached)') throw new Error('Switch to a branch first.');
    const main = await mainBranch(tree, branch, target.remote);
    const fork = line(await tree.run(['merge-base', 'HEAD', main.ref], { allowed: [1] }));
    if (!fork) throw new Error(`${branch} shares no history with ${main.name}.`);
    if (fork === head) {
      const onMain = target.remote === undefined && (main.ref === `refs/heads/${branch}` || main.name.endsWith('/' + branch));
      throw new Error((onMain ? `${branch} is the main branch, so there is no branch to measure.`
        : `${branch} has no commits that aren’t on ${main.name}.`) + ' Choose Working changes or a commit instead.');
    }
    const commits = Number(line(await tree.run(['rev-list', '--count', `${fork}..HEAD`])));
    patch = await diffBetween(fork, head);
    scope = `${branch} compared with ${main.name} (${plural(commits, 'commit')})`;
    identity = [fork, head];
  } else {
    const tracked = status.head
      ? [(await tree.run([...patchArgs, 'HEAD'], { limit: 64 * 1024 * 1024 })).toString('utf8')]
      : await Promise.all([[...patchArgs, '--cached'], patchArgs].map(async args => (await tree.run(args, { limit: 64 * 1024 * 1024 })).toString('utf8')));
    patch = tracked.join('');
    const paths = status.changes.filter(change => change.area === 'untracked').map(change => change.path);
    const hashes: string[] = [];
    for (const path of paths.slice(0, untrackedLimit)) {
      const text = await untrackedText(join(tree.repo.path, path));
      untracked.push({ path, lines: text?.lines ?? 0 });
      hashes.push(path + '\0' + (text?.hash ?? 'binary'));
    }
    if (!patch && !paths.length) throw new Error('There are no uncommitted changes.');
    scope = `the uncommitted changes${status.branch && status.branch !== '(detached)' ? ' on ' + status.branch : ''}`;
    identity = [status.head, hash(patch), hashes];
  }

  const changed = patchLines(patch);
  for (const file of untracked) changed.set(file.path, file.lines);
  if (!changed.size) throw new Error('There are no text changes to measure.');
  const changedLines = [...changed.values()].reduce((total, count) => total + count, 0);
  const files = [...changed].slice(0, 500).map(([path, count]) =>
    `- ${path} (${plural(count, 'changed line')}${untracked.some(file => file.path === path) ? ', new untracked file' : ''})`).join('\n')
    + (changed.size > 500 ? `\n- …and ${changed.size - 500} more` : '');
  const diff = patch.length > diffLimit ? patch.slice(0, diffLimit) + '\n[Diff shortened to fit. Read the changed files for the rest.]' : patch;
  const untrackedNote = untracked.length ? `\n\nNew untracked files are not in the diff above. Read them from the working tree.` : '';
  return {
    changed, files, diff: (diff || '(no tracked changes)') + untrackedNote,
    measure: {
      key: hash(1, level, identity, salt), level, scope,
      changedFiles: changed.size, changedLines,
      totalFiles: base.totalFiles, totalLines: base.totalLines,
    },
  };
}

/** Reads the agent's reply: a JSON object, possibly inside a code fence or with text around it. */
export function parseBlastReply(text: string): { risk: number; summary: string; reasons: string[]; dependents: { path: string; reason: string }[] } {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(text)?.[1] ?? text;
  const start = fenced.indexOf('{'), end = fenced.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('The agent did not reply with a blast radius. Try again.');
  let data: unknown;
  try { data = JSON.parse(fenced.slice(start, end + 1)); }
  catch { throw new Error('The agent’s reply was not valid JSON. Try again.'); }
  const value = data as Record<string, unknown>;
  const risk = Number(value?.risk);
  if (!Number.isFinite(risk)) throw new Error('The agent’s reply has no risk score. Try again.');
  const text_ = (item: unknown, limit: number) => typeof item === 'string' ? item.trim().slice(0, limit) : '';
  const reasons = Array.isArray(value.reasons) ? value.reasons.map(item => text_(item, 400)).filter(Boolean).slice(0, 8) : [];
  const dependents = (Array.isArray(value.dependents) ? value.dependents : []).slice(0, dependentLimit).flatMap(item => {
    const entry = item as Record<string, unknown>;
    const path = text_(entry?.path, 1000).replace(/^\.\//, '');
    return path ? [{ path, reason: text_(entry.reason, 300) }] : [];
  });
  return { risk: Math.round(Math.max(0, Math.min(100, risk))), summary: text_(value.summary, 2000), reasons, dependents };
}

/** Combines the agent's reply with what Git measured. Dependents that are not tracked text files are dropped. */
export function blastResult(reply: string, measurement: Measurement, base: Codebase, agent: string, now = Date.now()): BlastResult {
  const parsed = parseBlastReply(reply);
  const seen = new Set<string>();
  const dependents: BlastDependent[] = [];
  for (const item of parsed.dependents) {
    const lines = base.lines.get(item.path);
    if (lines === undefined || measurement.changed.has(item.path) || seen.has(item.path)) continue;
    seen.add(item.path);
    dependents.push({ ...item, lines });
  }
  const changedFileLines = [...measurement.changed].reduce((total, [path, count]) => total + (base.lines.get(path) ?? count), 0);
  const reachLines = Math.max(measurement.measure.changedLines, changedFileLines + dependents.reduce((total, item) => total + item.lines, 0));
  return {
    risk: parsed.risk, summary: parsed.summary, reasons: parsed.reasons, dependents,
    reachLines, reachFiles: measurement.changed.size + dependents.length, agent, createdAt: now,
  };
}
