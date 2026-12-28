import type { BranchBase, BranchFocus, BranchReview } from '../shared';
import { checkPath } from './git';
import type { Worktree } from './git';

const line = (data: Buffer) => data.toString('utf8').replace(/\r?\n$/, '');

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

/** The chosen base branch, or else the main branch of the chosen or tracked remote. */
export async function baseBranch(tree: Worktree, branch: string, { base, remote }: BranchBase) {
  if (base === undefined) return mainBranch(tree, branch, remote);
  if (!/^refs\/(?:heads|remotes)\//.test(base) ||
    line(await tree.run(['for-each-ref', '--format=%(refname)', base])) !== base) throw new Error('The base branch no longer exists.');
  return { name: base.replace(/^refs\/(?:heads|remotes)\//, ''), ref: base };
}

/** Finds the branch a user means by name. A plain name prefers the remote's copy, which a pull request is compared with. */
export async function findBase(tree: Worktree, name: string): Promise<string> {
  const refs = line(await tree.run(['for-each-ref', '--format=%(refname)', 'refs/remotes/', 'refs/heads/'])).split('\n');
  const { branch } = await tree.status();
  const tracked = line(await tree.run(['config', '--get', `branch.${branch}.remote`], { allowed: [1] }));
  const found = [name, 'refs/remotes/' + name, tracked && `refs/remotes/${tracked}/${name}`, 'refs/remotes/origin/' + name, 'refs/heads/' + name]
    .find(ref => ref && refs.includes(ref));
  if (!found) throw new Error(`Could not find a branch named ${name} to compare with. Fetch it first.`);
  return found;
}

/**
 * Everything the checked out branch changed since it split from its base, as one comparison. Later commits on the base
 * are left out. With `focus`, the review also holds that file when the branch left it unchanged.
 */
export async function reviewBranch(tree: Worktree, options: BranchBase & { focus?: BranchFocus }): Promise<BranchReview> {
  const { branch, head } = await tree.status();
  if (!head) throw new Error('Make a commit first.');
  const main = await baseBranch(tree, branch, options);
  const fork = line(await tree.run(['merge-base', head, main.ref], { allowed: [1] }));
  if (!fork) throw new Error(`${branch} shares no history with ${main.name}.`);
  const commits = Number(line(await tree.run(['rev-list', '--count', `${fork}..${head}`])));
  const review = await tree.review(head, fork);
  const onMain = options.base === undefined && options.remote === undefined &&
    (main.ref === `refs/heads/${branch}` || main.name.endsWith('/' + branch));
  const result: BranchReview = { branch, base: main, commits, onMain, review: { comparison: review.comparison, changes: review.changes } };
  if (options.focus) result.review.focus = await locate(tree, result, options.focus);
  return result;
}

/** Checks that a file and line exist on the branch, and adds the file to the review when the branch did not change it. */
async function locate(tree: Worktree, { review }: BranchReview, focus: BranchFocus): Promise<BranchFocus> {
  if (typeof focus.path !== 'string' || (focus.line !== undefined && !(Number.isSafeInteger(focus.line) && focus.line > 0))) {
    throw new Error('Choose a file and line.');
  }
  checkPath(focus.path);
  const change = review.changes.find(item => item.path === focus.path) ?? review.changes.find(item => item.oldPath === focus.path);
  // A deleted file has no lines in the new version.
  if (change?.status.startsWith('D')) return { path: change.path };
  const path = change?.path ?? focus.path;
  const text = await tree.textAt(review.comparison.target, path);
  if (text === undefined) throw new Error(`${path} is not on this branch.`);
  if (!change && focus.line === undefined) throw new Error(`${path} was not changed on this branch. Add a line number to see it anyway.`);
  if (!change) review.changes.push({ path, status: '=', area: 'history' });
  if (focus.line === undefined || text === null) return { path };
  const count = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  if (focus.line > count) throw new Error(`${path} has ${count} ${count === 1 ? 'line' : 'lines'}, so line ${focus.line} does not exist.`);
  return { path, line: focus.line };
}
