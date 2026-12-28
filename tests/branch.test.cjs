const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { findBase, reviewBranch } = require('../dist/branch.cjs');
const { Git, showLine } = require('../dist/git.cjs');

const text = (count, edits = {}) => Array.from({ length: count }, (_, index) => (edits[index + 1] ?? 'line ' + (index + 1)) + '\n').join('');
const header = hunk => hunk.header.replace(/ @@.*/, '');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'warden-branch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = async (files, message) => {
    for (const [path, value] of Object.entries(files)) await writeFile(join(root, path), value);
    git('add', '.');
    git('commit', '-qm', message);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'branch@example.test');
  git('config', 'user.name', 'Branch Test');
  git('config', 'core.autocrlf', 'false');
  await commit({ 'long.txt': text(60), 'same.txt': text(30), 'gone.txt': 'gone\n', 'old name.txt': text(20) }, 'Base');
  return { git, commit, tree: await new Git().open(root) };
}

test('combines every commit on a branch and leaves out later commits on the base', async t => {
  const { git, commit, tree } = await fixture(t);
  git('switch', '-qc', 'feature');
  await commit({ 'long.txt': text(60, { 5: 'first commit' }) }, 'One');
  git('mv', 'old name.txt', 'new name.txt');
  git('rm', '-q', 'gone.txt');
  await commit({ 'long.txt': text(60, { 5: 'first commit', 50: 'second commit' }) }, 'Two');
  git('switch', '-q', 'main');
  await commit({ 'main only.txt': 'later\n' }, 'Later on main');
  git('switch', '-q', 'feature');
  await writeFile(join(tree.repo.path, 'long.txt'), 'uncommitted\n');

  const view = await reviewBranch(tree, {});
  assert.deepEqual([view.branch, view.base.name, view.commits, view.onMain], ['feature', 'main', 2, false]);
  assert.deepEqual(view.review.changes.map(item => [item.status[0], item.path]),
    [['D', 'gone.txt'], ['M', 'long.txt'], ['R', 'new name.txt']]);
  const long = view.review.changes[1];
  const diff = await tree.diff(long, view.review.comparison);
  assert.deepEqual(diff.hunks.map(header), ['@@ -2,7 +2,7', '@@ -47,7 +47,7']);
  assert.match(JSON.stringify(diff.hunks), /first commit.*second commit/);

  const focused = async (path, line) => (await reviewBranch(tree, { focus: { path, line } })).review;
  assert.deepEqual((await focused('long.txt', 25)).focus, { path: 'long.txt', line: 25 });
  const shown = await tree.diff(long, view.review.comparison, 25);
  assert.deepEqual(shown.hunks.map(header), ['@@ -2,7 +2,7', '@@ -15,21 +15,21', '@@ -47,7 +47,7']);
  assert.equal(shown.hunks[1].lines[10], ' line 25');
  assert.deepEqual((await focused('old name.txt', 3)).focus, { path: 'new name.txt', line: 3 }, 'follows a rename');
  assert.deepEqual((await focused('gone.txt', 1)).focus, { path: 'gone.txt' }, 'a deleted file has no lines');
  const same = await focused('same.txt', 30);
  const unchanged = same.changes.at(-1);
  assert.deepEqual(unchanged, { path: 'same.txt', status: '=', area: 'history' });
  assert.deepEqual((await tree.diff(unchanged, same.comparison, 30)).hunks.map(header), ['@@ -20,11 +20,11']);
  await assert.rejects(focused('same.txt'), /was not changed on this branch/);
  await assert.rejects(focused('same.txt', 31), /has 30 lines, so line 31/);
  await assert.rejects(focused('nowhere.txt', 1), /not on this branch/);
  await assert.rejects(focused('../outside', 1));

  git('checkout', '-q', '-f', '--detach');
  assert.equal((await reviewBranch(tree, {})).commits, 2, 'a detached HEAD can be reviewed');
  git('switch', '-q', 'main');
  const main = await reviewBranch(tree, {});
  assert.deepEqual([main.commits, main.onMain, main.review.changes.length], [0, true, 0]);
});

test('compares with a chosen base and prefers the remote copy of a plain name', async t => {
  const { git, commit, tree } = await fixture(t);
  git('branch', 'release');
  git('update-ref', 'refs/remotes/origin/release', 'HEAD');
  git('switch', '-qc', 'develop');
  await commit({ 'develop.txt': 'develop\n' }, 'Develop');
  git('switch', '-qc', 'feature');
  await commit({ 'feature.txt': 'feature\n' }, 'Feature');
  assert.equal((await reviewBranch(tree, {})).commits, 2);
  const base = await findBase(tree, 'develop');
  assert.equal(base, 'refs/heads/develop');
  const view = await reviewBranch(tree, { base });
  assert.deepEqual([view.base.name, view.commits, view.review.changes.map(item => item.path)], ['develop', 1, ['feature.txt']]);
  assert.equal(await findBase(tree, 'release'), 'refs/remotes/origin/release');
  assert.equal(await findBase(tree, 'refs/heads/release'), 'refs/heads/release');
  await assert.rejects(findBase(tree, 'missing'), /Could not find a branch named missing/);
  await assert.rejects(reviewBranch(tree, { base: 'refs/heads/missing' }), /no longer exists/);
  await assert.rejects(reviewBranch(tree, { base: '--all' }), /no longer exists/);
});

test('adds unchanged lines without repeating the ones in nearby hunks', () => {
  const hunks = [{ header: '@@ -10,2 +10,4 @@', lines: [] }, { header: '@@ -30,3 +31,0 @@', lines: [] }];
  const add = line => showLine(hunks, text(40), line).map(header);
  assert.deepEqual(add(11), hunks.map(header), 'already shown');
  assert.deepEqual(add(1), ['@@ -1,9 +1,9', '@@ -10,2 +10,4', '@@ -30,3 +31,0']);
  assert.deepEqual(add(14), ['@@ -10,2 +10,4', '@@ -12,11 +14,11', '@@ -30,3 +31,0']);
  assert.deepEqual(add(40), ['@@ -10,2 +10,4', '@@ -30,3 +31,0', '@@ -33,9 +32,9']);
  assert.deepEqual(add(41), hunks.map(header), 'past the end');
  assert.deepEqual(showLine([], 'only', 1), [{ header: '@@ -1,1 +1,1 @@ Unchanged lines', lines: [' only'] }]);
});
