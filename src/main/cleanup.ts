import { access } from 'node:fs/promises';
import type { AgentResult, ConfirmationChoice, Removal } from '../shared';
import type { Worktree } from './git';

const line = (data: Buffer) => data.toString('utf8').replace(/\r?\n$/, '');
/** Long-lived branches that stay even when every commit on them is merged. */
const longLived = ['main', 'master', 'trunk', 'develop'];
/** The most branches the agent is asked about in one run. */
const unclearLimit = 30;

/** What the app does for a cleanup beyond running Git: worktree trust, the dialog and saved settings. */
export interface CleanupHost {
  /** Checks that a linked worktree can be removed. Throws the reason when it cannot. */
  inspect(path: string): Promise<Removal>;
  /** Removes a worktree that `inspect` returned, if it has not changed since. */
  remove(preview: Removal): Promise<string | undefined>;
  /** Asks which branches to delete. Returns undefined when the user cancels. */
  choose(choices: ConfirmationChoice[], base: string): Promise<string[] | undefined>;
}

interface Candidate { branch: string; tip: string; reason: string; verified: boolean; gone: boolean; date: string; worktree?: Removal }
interface Kept { branch: string; reason: string }
interface Scan { merged: Candidate[]; unclear: Candidate[]; kept: Kept[] }

/** How Git can tell that a branch outside the base's history was merged, or undefined when it cannot. */
async function mergedAnotherWay(tree: Worktree, tip: string, base: string, name: string): Promise<string | undefined> {
  const fork = line(await tree.run(['merge-base', tip, base], { allowed: [1] })).split('\n')[0];
  if (!fork) return;
  const onBase = async (commit: string) => {
    const marks = line(await tree.run(['cherry', base, commit])).split('\n').filter(Boolean);
    return marks.length > 0 && marks.every(mark => mark.startsWith('- '));
  };
  // `git cherry` leaves out merges, which can hold edits of their own.
  const merges = line(await tree.run(['rev-list', '--count', '--merges', `${base}..${tip}`]));
  if (merges === '0' && await onBase(tip)) return `Rebased or cherry-picked onto ${name}`;
  // One commit with everything the branch changed matches a squash merge, even after later work on the base.
  const identity = { GIT_AUTHOR_NAME: 'Git Warden', GIT_AUTHOR_EMAIL: 'warden@localhost', GIT_COMMITTER_NAME: 'Git Warden', GIT_COMMITTER_EMAIL: 'warden@localhost' };
  const squashed = line(await tree.run(['commit-tree', `${tip}^{tree}`, '-p', fork, '-m', 'Squash'], { env: identity }));
  if (await onBase(squashed)) return `Squash merged into ${name}`;
  // Exit code 1 means conflicts. Git before 2.38 cannot merge without a working tree and reports a usage error.
  const merged = await tree.run(['merge-tree', '--write-tree', base, tip]).then(line, () => undefined);
  tree.signal?.throwIfAborted();
  if (merged && merged === line(await tree.run(['rev-parse', `${base}^{tree}`]))) return `${name} already has all of its changes`;
}

/** Sorts the local branches into merged ones, ones Git cannot decide on, and merged ones that have to stay. */
async function scan(tree: Worktree, base: string, name: string, baseBranch: string, host: CleanupHost): Promise<Scan> {
  const worktrees = await tree.worktrees();
  const refs = async (...args: string[]) => line(await tree.run(['for-each-ref', ...args, 'refs/heads/'])).split('\n').filter(Boolean);
  const inHistory = new Set(await refs('--format=%(refname)', '--merged=' + base));
  const rows = await refs('--sort=-committerdate', '--format=%(refname)%00%(objectname)%00%(upstream:track)%00%(symref)%00%(committerdate:short)');
  let mainline: Set<string> | undefined;
  const result: Scan = { merged: [], unclear: [], kept: [] };
  for (const row of rows) {
    const [ref, tip, track, symref, date] = row.split('\0');
    const branch = ref.slice('refs/heads/'.length);
    if (symref || branch === baseBranch || longLived.includes(branch)) continue;
    const gone = track === '[gone]';
    let reason: string | undefined;
    if (inHistory.has(ref)) {
      mainline ??= new Set(line(await tree.run(['rev-list', '--first-parent', base])).split('\n'));
      // A new branch looks the same as a fast-forwarded one, so look for signs of work before calling it merged.
      if (mainline.has(tip) && !gone) {
        const log = line(await tree.run(['log', '-g', '--format=%gs', ref, '--'], { allowed: [128] }));
        if (!/^(?:commit|cherry-pick|am|revert)\b/m.test(log)) {
          result.kept.push({ branch, reason: 'It has no commits of its own yet.' });
          continue;
        }
      }
      reason = `Merged into ${name}`;
    } else reason = await mergedAnotherWay(tree, tip, base, name);
    const candidate: Candidate = { branch, tip, reason: reason ?? '', verified: Boolean(reason), gone, date };
    const entry = worktrees.find(item => !item.detached && item.branch === branch);
    try {
      if (entry?.path === tree.repo.path) throw new Error('It is the current branch.');
      if (entry?.main) throw new Error('It is checked out in the main worktree.');
      if (entry?.locked) throw new Error('Its worktree is locked.');
      if (entry) {
        await access(entry.path).catch(() => { throw new Error('Its worktree folder is missing.'); });
        candidate.worktree = await host.inspect(entry.path);
      }
    } catch (error) {
      // Unmerged branches stay anyway, so only explain the merged ones.
      if (reason) result.kept.push({ branch, reason: (error as Error).message });
      continue;
    }
    result[reason ? 'merged' : 'unclear'].push(candidate);
  }
  return result;
}

async function describe(tree: Worktree, { branch, tip, gone, date }: Candidate, base: string): Promise<string> {
  const commits = line(await tree.run(['log', '-n', '20', '--format=- %h %s', `${base}..${tip}`]));
  const files = line(await tree.run(['diff', '--name-only', `${base}...${tip}`], { allowed: [128] })).split('\n').filter(Boolean);
  return [`Branch: ${branch}`, `Last commit: ${date}`, ...gone ? ['Its remote branch was deleted.'] : [], 'Commits:', commits,
    'Changed files: ' + files.slice(0, 20).join(', ') + (files.length > 20 ? ` and ${files.length - 20} more` : '')].join('\n');
}

/** Reads the branches the agent considers merged. Names that were not in the prompt are ignored. */
export function mergedReply(reply: string, asked: string[]): Map<string, string> {
  const invalid = new Error('The agent did not reply with a list of branches.');
  const start = reply.indexOf('['), end = reply.lastIndexOf(']');
  if (start < 0 || end < start) throw invalid;
  let data: unknown;
  try { data = JSON.parse(reply.slice(start, end + 1)); } catch { throw invalid; }
  if (!Array.isArray(data)) throw invalid;
  return new Map(data.filter(item => asked.includes(item?.branch))
    .map(item => [item.branch, typeof item.reason === 'string' ? item.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '']));
}

const count = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

/** Finds merged branches, asks the user which to delete, and deletes them with their worktrees. */
export async function cleanUp({ tree: source, remote, base, host, signal, emit, lock, ask }: {
  tree: Worktree; remote: string; base: string; host: CleanupHost; signal: AbortSignal;
  emit(kind: 'step' | 'output', text: string): void; lock<T>(operation: () => Promise<T>): Promise<T>;
  /** Fills the prompt with these values and returns the agent's reply. */
  ask(values: Record<string, string>): Promise<string>;
}): Promise<AgentResult> {
  const tree = source.forRead(signal);
  const name = `${remote}/${base}`;
  const tip = line(await tree.run(['rev-parse', '--verify', '--quiet', `refs/remotes/${name}^{commit}`], { allowed: [1] }));
  if (!tip) throw new Error(`Could not find ${name}. Fetch from ${remote} first.`);
  emit('step', `Looking for branches merged into ${name}`);
  const { merged, unclear, kept } = await scan(tree, tip, name, base, host);
  if (unclear.length) {
    // Branches deleted on the remote are the most likely to be merged, so ask about them first.
    const asked = unclear.sort((a, b) => Number(b.gone) - Number(a.gone)).slice(0, unclearLimit);
    if (asked.length < unclear.length) emit('output', `Only ${unclearLimit} of ${unclear.length} unclear branches were sent to the agent.\n`);
    try {
      const reply = await ask({
        cleanupBase: name,
        cleanupBranches: (await Promise.all(asked.map(item => describe(tree, item, tip)))).join('\n\n'),
        cleanupCommits: line(await tree.run(['log', '-n', '200', '--format=- %h %s', tip])).slice(0, 20_000),
      });
      const chosen = mergedReply(reply, asked.map(item => item.branch));
      for (const item of asked) {
        const reason = chosen.get(item.branch);
        if (reason !== undefined) merged.push({ ...item, reason: 'Git can’t confirm this one. The agent says: ' + (reason || 'It looks merged.') });
      }
    } catch (error) {
      if (signal.aborted) throw error;
      // The branches Git verified do not depend on the agent.
      emit('output', `The agent could not check ${count(asked.length, 'branch', 'branches')}. ${(error as Error).message}\n`);
      for (const item of asked) kept.push({ branch: item.branch, reason: 'Git can’t tell if it was merged, and the agent could not check it.' });
    }
  } else emit('step', 'Git could decide on every branch, so the agent was not needed');
  signal.throwIfAborted();

  const keptText = () => kept.length ? 'Kept\n' + kept.map(item => `- ${item.branch}: ${item.reason}`).join('\n') : undefined;
  if (!merged.length) return { status: 'done', message: 'There are no merged branches to delete.', answer: keptText(), undo: false };
  emit('step', 'Waiting for you to choose what to delete');
  const picked = await host.choose(merged.map(({ branch, reason, verified, worktree }) => {
    const ignored = worktree?.ignored ?? [];
    return {
      id: branch, label: branch, worktree: worktree && { path: worktree.path, identity: worktree.identity },
      // Ignored files cannot be restored from Git, so deleting them has to be a choice.
      checked: verified && !ignored.length,
      details: [reason, ...worktree ? ['Also deletes its worktree: ' + worktree.path] : [],
        ...ignored.length ? ['Also deletes ignored files: ' + ignored.slice(0, 6).join(', ') + (ignored.length > 6 ? ` and ${ignored.length - 6} more` : '')] : []],
    };
  }), name);
  if (!picked?.length || signal.aborted) return { status: 'canceled', message: 'Canceled. Nothing was deleted.', undo: false };

  const deleted: string[] = [];
  const removed: { path: string; identity: string }[] = [];
  for (const { branch, tip: reviewed, worktree } of merged.filter(item => picked.includes(item.branch))) {
    if (signal.aborted) break;
    let folder = '';
    try {
      await lock(async () => {
        const ref = 'refs/heads/' + branch;
        // `source` has no signal, so canceling never stops Git in the middle of a removal.
        const unchanged = async () => line(await source.run(['rev-parse', '--verify', '--quiet', ref], { allowed: [1] })) === reviewed;
        if (!await unchanged()) throw new Error('It changed after it was checked.');
        if (worktree) {
          emit('step', 'Removing ' + worktree.path);
          const warning = await host.remove(worktree);
          folder = worktree.path;
          removed.push({ path: worktree.path, identity: worktree.identity });
          if (warning) emit('output', warning + '\n');
          if (!await unchanged()) throw new Error('It changed after it was checked.');
        }
        emit('step', `git branch -D -- ${branch}`);
        await source.run(['branch', '-D', '--', branch]);
      });
      emit('output', `Deleted ${branch} (was ${reviewed}).\n`);
      deleted.push(`- ${branch} (was ${reviewed.slice(0, 12)})${folder && ` and its worktree ${folder}`}`);
    } catch (error) {
      kept.push({ branch, reason: (folder ? 'Its worktree was removed, but the branch stays. ' : '') + (error as Error).message });
    }
  }
  const total = [count(deleted.length, 'branch', 'branches'), ...removed.length ? [count(removed.length, 'worktree', 'worktrees')] : []].join(' and ');
  const failed = deleted.length + kept.filter(item => picked.includes(item.branch)).length < picked.length ? ' Canceled before the rest.'
    : kept.some(item => picked.includes(item.branch)) ? ' Some could not be deleted.' : '';
  return {
    status: signal.aborted ? 'canceled' : deleted.length ? 'done' : 'failed', message: `Deleted ${total}.${failed}`,
    answer: [deleted.length ? 'Deleted\n' + deleted.join('\n') : undefined, keptText()].filter(Boolean).join('\n\n') || undefined,
    removed, undo: false,
  };
}
