const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, mkdir, readFile, rm, truncate, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { Git } = require('../dist/git.cjs');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'warden-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'warden@example.test');
  git(root, 'config', 'user.name', 'Warden Test');
  git(root, 'config', 'core.autocrlf', 'false');
  const tree = await new Git().open(root);
  return {
    root, tree,
    write: (path, data) => writeFile(join(root, path), data),
    command: (...args) => git(root, ...args),
    change: async (path, area) => (await tree.snapshot()).changes.find(item => item.path === path && item.area === area),
  };
}

test('stages a later text hunk, rejects stale patches, then unstages', async t => {
  const { tree, write, command, change } = await fixture(t);
  const path = 'notes ü.txt';
  const text = Array.from({ length: 22 }, (_value, index) => 'line ' + (index + 1)).join('\n') + '\n';
  await write(path, text);
  await tree.action({ name: 'stage', change: await change(path, 'untracked') });
  await tree.action({ name: 'commit', value: 'Initial notes' });
  await write(path, text.replace('line 1\n', 'one\nextra\n').replace('line 21\n', 'twenty-one\n'));
  const unstaged = await change(path, 'unstaged');
  const diff = await tree.diff(unstaged);
  assert.equal(diff.hunks.length, 2);
  await tree.action({ name: 'stageHunk', change: unstaged, token: diff.token, hunk: 1 });
  assert.match(command('diff', '--cached'), /\+twenty-one/);
  assert.doesNotMatch(command('diff', '--cached'), /\+extra/);
  await assert.rejects(tree.action({ name: 'stageHunk', change: unstaged, token: diff.token, hunk: 0 }), /changed/);
  const staged = await change(path, 'staged');
  const stagedDiff = await tree.diff(staged);
  await tree.action({ name: 'unstageHunk', change: staged, token: stagedDiff.token, hunk: 0 });
  assert.equal(command('diff', '--cached'), '');
  assert.match(command('diff'), /\+extra/);
});

test('stages and unstages a selection before the first commit', async t => {
  const { root, tree, write, command, change } = await fixture(t);
  const paths = ['with spaces.txt', '[literal].txt'];
  for (const path of [...paths, 'l.txt']) await write(path, path);
  const batch = area => Promise.all(paths.map(path => change(path, area)));
  await tree.action({ name: 'stage', changes: await batch('untracked') });
  assert.deepEqual(command('diff', '--cached', '--name-only').split('\n'), [...paths].sort());
  await tree.action({ name: 'unstage', changes: await batch('staged') });
  assert.equal(command('diff', '--cached', '--name-only'), '');
  for (const path of paths) assert.equal(await readFile(join(root, path), 'utf8'), path);
});

test('validates a mixed discard selection and preserves the index', async t => {
  const { root, tree, write, command, change } = await fixture(t);
  const partial = 'partially staged.txt';
  const deleted = 'deleted.txt';
  for (const path of [partial, deleted, 'unrelated.txt']) await write(path, 'committed\n');
  command('add', '.');
  command('commit', '-m', 'Initial files');
  await write(partial, 'staged\n');
  command('add', '--', partial);
  await write(partial, 'unstaged\n');
  await write('unrelated.txt', 'unrelated edit\n');
  await write('untracked.txt', 'selected untracked file\n');
  await write('other.txt', 'unselected untracked file\n');
  await rm(join(root, deleted));
  const batch = await Promise.all([change('untracked.txt', 'untracked'), change(partial, 'unstaged'), change(deleted, 'unstaged')]);
  await write(deleted, 'committed\n');
  await assert.rejects(tree.action({ name: 'discard', changes: batch }), /changed on disk/);
  assert.equal(await readFile(join(root, partial), 'utf8'), 'unstaged\n');
  assert.equal(await readFile(join(root, 'untracked.txt'), 'utf8'), 'selected untracked file\n');
  await rm(join(root, deleted));
  const index = command('diff', '--cached');
  await tree.action({ name: 'discard', changes: batch });
  assert.equal(command('diff', '--cached'), index);
  assert.equal(command('diff', '--name-only'), 'unrelated.txt');
  assert.equal(await readFile(join(root, partial), 'utf8'), 'staged\n');
  assert.equal(await readFile(join(root, deleted), 'utf8'), 'committed\n');
  await assert.rejects(readFile(join(root, 'untracked.txt')), { code: 'ENOENT' });
  assert.equal(await readFile(join(root, 'other.txt'), 'utf8'), 'unselected untracked file\n');
});

test('a discard leaves untracked files alone when a directory blocks restoring a file', async t => {
  const { root, tree, write, command, change } = await fixture(t);
  await write('blocked', 'committed\n');
  command('add', 'blocked');
  command('commit', '-m', 'Initial file');
  await rm(join(root, 'blocked'));
  await mkdir(join(root, 'blocked'));
  await write('blocked/keep.txt', 'keep\n');
  await write('remove.txt', 'selected\n');
  const changes = await Promise.all([change('blocked', 'unstaged'), change('remove.txt', 'untracked')]);
  await assert.rejects(tree.action({ name: 'discard', changes }), /Move the directory at blocked/);
  assert.equal(await readFile(join(root, 'blocked', 'keep.txt'), 'utf8'), 'keep\n');
  assert.equal(await readFile(join(root, 'remove.txt'), 'utf8'), 'selected\n');
});

test('SVG keeps full revisions alongside searchable and stageable text hunks', async t => {
  const { tree, write, command, change } = await fixture(t);
  const path = 'trail.SVG';
  const svg = color => `<svg xmlns="http://www.w3.org/2000/svg"><circle fill="${color}"/></svg>\n`;
  await write(path, svg('red'));
  command('add', path);
  command('commit', '-m', 'Red');
  await write(path, svg('blue'));
  command('add', path);
  await write(path, svg('green'));
  const staged = await tree.diff(await change(path, 'staged'));
  assert.equal(staged.before.text, svg('red'));
  assert.equal(staged.after.text, svg('blue'));
  const item = await change(path, 'unstaged');
  const diff = await tree.diff(item);
  assert.equal(diff.svg, true);
  assert.equal(diff.kind, 'text');
  assert.equal(diff.before.text, svg('blue'));
  assert.equal(diff.after.text, svg('green'));
  assert.match(JSON.stringify(diff.hunks), /green/);
  await tree.action({ name: 'stageHunk', change: item, token: diff.token, hunk: 0 });
  command('commit', '-m', 'Green');
  const review = await tree.review(command('rev-parse', 'HEAD'));
  const history = await tree.diff(review.changes[0], review.comparison);
  assert.equal(history.before.text, svg('red'));
  assert.equal(history.after.text, svg('green'));
});

test('shows unborn commits, image bytes from every comparison, and old rename paths', async t => {
  const { tree, write, command, change } = await fixture(t);
  const first = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const second = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]);
  await write('before.png', first);
  const untracked = await change('before.png', 'untracked');
  assert.equal((await tree.diff(untracked)).before.kind, 'missing');
  await tree.action({ name: 'stage', change: untracked });
  const staged = await change('before.png', 'staged');
  assert.equal((await tree.diff(staged)).before.kind, 'missing');
  await tree.action({ name: 'unstage', change: staged });
  command('add', '.');
  command('commit', '-m', 'Add image');
  const initial = command('rev-parse', 'HEAD');
  const firstReview = await tree.review(initial);
  assert.equal(firstReview.changes.length, 1);
  assert.deepEqual((await tree.diff(firstReview.changes[0], firstReview.comparison)).after.bytes, Uint8Array.from(first));
  command('mv', 'before.png', 'after.png');
  const rename = await change('after.png', 'staged');
  assert.equal(rename.oldPath, 'before.png');
  const renameDiff = await tree.diff(rename);
  assert.deepEqual(renameDiff.before.bytes, renameDiff.after.bytes);
  assert.equal(renameDiff.before.hash, renameDiff.after.hash);
  command('commit', '-m', 'Move image');
  await write('after.png', second);
  const work = await tree.diff(await change('after.png', 'unstaged'));
  assert.deepEqual(work.before.bytes, Uint8Array.from(first));
  assert.deepEqual(work.after.bytes, Uint8Array.from(second));
  assert.match(work.after.hash, /^[0-9a-f]{64}$/);
  assert.notEqual(work.before.hash, work.after.hash);
  command('add', '.');
  command('commit', '-m', 'Edit image');
  const tip = command('rev-parse', 'HEAD');
  const review = await tree.review(tip, initial);
  assert.equal(review.changes.at(-1).area, 'history');
  assert.equal((await tree.history()).length, 3);
  assert.equal((await tree.history('after.png')).length, 3);
  command('switch', '--detach');
  assert.equal((await tree.snapshot()).branch, '(detached)');
});

test('loads the correct audio versions from the worktree, index, and history', async t => {
  const { tree, write, command, change } = await fixture(t);
  const first = Buffer.from('first audio sample');
  const second = Buffer.from('second audio sample');
  const path = 'sound.WAV';
  await write(path, first);
  const untracked = await tree.diff(await change(path, 'untracked'));
  assert.equal(untracked.kind, 'audio');
  assert.equal(untracked.before.kind, 'missing');
  assert.equal(untracked.after.mime, 'audio/wav');
  assert.deepEqual(untracked.after.bytes, Uint8Array.from(first));

  command('add', path);
  const added = await tree.diff(await change(path, 'staged'));
  assert.equal(added.before.kind, 'missing');
  assert.deepEqual(added.after.bytes, Uint8Array.from(first));
  command('commit', '-m', 'Add sound');
  const base = command('rev-parse', 'HEAD');

  await write(path, second);
  const unstaged = await tree.diff(await change(path, 'unstaged'));
  assert.deepEqual(unstaged.before.bytes, Uint8Array.from(first));
  assert.deepEqual(unstaged.after.bytes, Uint8Array.from(second));
  assert.deepEqual(unstaged.hunks, []);
  assert.equal(unstaged.token, undefined);
  command('add', path);
  const staged = await tree.diff(await change(path, 'staged'));
  assert.deepEqual(staged.before.bytes, Uint8Array.from(first));
  assert.deepEqual(staged.after.bytes, Uint8Array.from(second));

  command('commit', '-m', 'Edit sound');
  const edited = command('rev-parse', 'HEAD');
  command('mv', path, 'sound.oga');
  const renamed = await tree.diff(await change('sound.oga', 'staged'));
  assert.equal(renamed.before.mime, 'audio/wav');
  assert.equal(renamed.after.mime, 'audio/ogg');
  assert.deepEqual(renamed.before.bytes, renamed.after.bytes);
  command('commit', '-m', 'Rename sound');
  const tip = command('rev-parse', 'HEAD');
  const revision = await tree.review(edited, base);
  const historicalEdit = await tree.diff(revision.changes[0], revision.comparison);
  assert.deepEqual(historicalEdit.before.bytes, Uint8Array.from(first));
  assert.deepEqual(historicalEdit.after.bytes, Uint8Array.from(second));
  const renameReview = await tree.review(tip, edited);
  const historicalRename = await tree.diff(renameReview.changes[0], renameReview.comparison);
  assert.equal(historicalRename.before.mime, 'audio/wav');
  assert.equal(historicalRename.after.mime, 'audio/ogg');

  command('rm', 'sound.oga');
  const deleted = await tree.diff(await change('sound.oga', 'staged'));
  assert.equal(deleted.kind, 'audio');
  assert.deepEqual(deleted.before.bytes, Uint8Array.from(second));
  assert.equal(deleted.after.kind, 'missing');
});

test('reports unavailable audio independently of the other version', async t => {
  const { root, tree, write, command, change } = await fixture(t);
  const path = 'music.flac';
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 42\n`;
  await write(path, pointer);
  const untracked = await tree.diff(await change(path, 'untracked'));
  assert.equal(untracked.kind, 'audio');
  assert.equal(untracked.before.kind, 'missing');
  assert.equal(untracked.after.kind, 'lfs');
  command('add', path);
  command('commit', '-m', 'Track music');
  await write(path, Buffer.from('fLaC'));
  const available = await tree.diff(await change(path, 'unstaged'));
  assert.equal(available.kind, 'audio');
  assert.equal(available.before.kind, 'lfs');
  assert.equal(available.after.kind, 'audio');

  const size = 24 * 1024 * 1024 + 1;
  await truncate(join(root, path), size);
  const oversized = await tree.diff(await change(path, 'unstaged'));
  assert.equal(oversized.kind, 'audio');
  assert.equal(oversized.before.kind, 'lfs');
  assert.deepEqual(oversized.after, { kind: 'large', size });
  command('add', path);
  const staged = await tree.diff(await change(path, 'staged'));
  assert.deepEqual(staged.after, { kind: 'large', size });
});

test('detects and resolves an externally started merge and a rebase after reopening', async t => {
  const { root, tree, write, command, change } = await fixture(t);
  await write('shared.txt', 'base\n');
  command('add', '.');
  command('commit', '-m', 'Base');
  await tree.action({ name: 'createBranch', value: 'feature' });
  await write('shared.txt', 'feature\n');
  command('commit', '-am', 'Feature');
  await tree.action({ name: 'switch', value: 'main' });
  await write('shared.txt', 'main\n');
  command('commit', '-am', 'Main');
  assert.throws(() => command('merge', 'feature'));
  const reopened = await new Git().open(root);
  assert.equal((await reopened.snapshot()).operation.kind, 'merge');
  const conflicted = await change('shared.txt', 'conflict');
  const parts = await reopened.conflict(conflicted);
  assert.equal(parts.base.text, 'base\n');
  assert.equal(parts.current.text, 'main\n');
  assert.equal(parts.incoming.text, 'feature\n');
  await reopened.action({ name: 'resolve', change: conflicted, resolution: 'edit', value: 'merged\n' });
  await reopened.action({ name: 'continue' });
  assert.equal((await reopened.snapshot()).operation, undefined);
  assert.equal(command('show', 'HEAD:shared.txt'), 'merged');
  command('switch', 'feature');
  // Use an independent branch from the original shared base to force a rebase conflict.
  command('branch', 'other', 'HEAD^');
  command('switch', 'other');
  await write('shared.txt', 'other\n');
  command('commit', '-am', 'Other');
  assert.throws(() => command('rebase', 'feature'));
  assert.equal((await reopened.snapshot()).operation.kind, 'rebase');
  const rebasing = await change('shared.txt', 'conflict');
  const sides = await reopened.conflict(rebasing);
  assert.equal(sides.current.text, 'feature\n');
  assert.equal(sides.incoming.text, 'other\n');
  await reopened.action({ name: 'resolve', change: rebasing, resolution: 'incoming' });
  await reopened.action({ name: 'continue' });
  assert.equal(command('show', 'HEAD:shared.txt'), 'other');
});

test('renames local tags atomically while keeping tag objects and published names intact', async t => {
  const { root, tree, command } = await fixture(t);
  const remote = join(root, 'origin.git');
  command('init', '--bare', remote);
  command('remote', 'add', 'origin', remote);
  command('commit', '--allow-empty', '-m', 'Release');
  const commit = command('rev-parse', 'HEAD');
  command('tag', 'plain');
  command('tag', '-a', 'annotated', '-m', 'Original message');
  command('tag', '-a', 'signed', '-m', 'Release\n\n-----BEGIN SSH SIGNATURE-----\ntest\n-----END SSH SIGNATURE-----');
  command('push', 'origin', 'refs/tags/plain');
  const { tags } = await tree.commitTags(commit);
  for (const { ref, object } of tags) {
    const secondary = 'release/' + ref.slice('refs/tags/'.length);
    await tree.action({ name: 'renameTag', value: ref, secondary, expectedTag: { object, commit } });
    assert.equal(command('rev-parse', 'refs/tags/' + secondary), object);
  }
  assert.equal(command('tag', '--list'), 'release/annotated\nrelease/plain\nrelease/signed');
  assert.equal(git(remote, 'tag', '--list'), 'plain');
});

test('rejects invalid, duplicate and stale renames without losing either tag', async t => {
  const { tree, command } = await fixture(t);
  command('commit', '--allow-empty', '-m', 'First');
  const commit = command('rev-parse', 'HEAD');
  command('tag', 'old');
  command('tag', 'taken');
  const rename = secondary => tree.action({ name: 'renameTag', value: 'refs/tags/old', secondary,
    expectedTag: { object: commit, commit } });
  for (const name of ['old', 'taken', 'bad name', '-invalid', 'bad\nname']) await assert.rejects(rename(name));
  assert.equal(command('rev-parse', 'refs/tags/old'), commit);
  assert.equal(command('rev-parse', 'refs/tags/taken'), commit);
  command('commit', '--allow-empty', '-m', 'Next');
  command('tag', '-f', 'old');
  await assert.rejects(rename('new'), /changed/);
  assert.equal(command('rev-parse', 'refs/tags/old'), command('rev-parse', 'HEAD'));
  assert.equal(command('tag', '--list', 'new'), '');
});

test('checks out a tag with a detached HEAD, even when a branch shares its name', async t => {
  const { tree, write, command } = await fixture(t);
  await write('shared.txt', 'one\n');
  command('add', '.');
  command('commit', '-m', 'One');
  const tagged = command('rev-parse', 'HEAD');
  command('tag', '-a', 'v1', '-m', 'First');
  await write('shared.txt', 'two\n');
  command('commit', '-am', 'Two');
  command('branch', 'v1');
  await tree.action({ name: 'switchTag', value: 'refs/tags/v1' });
  const snapshot = await tree.snapshot();
  assert.equal(snapshot.branch, '(detached)');
  assert.equal(snapshot.head, tagged);
  await assert.rejects(tree.action({ name: 'switchTag', value: 'main' }), /Choose a local tag/);
});

test('switches to a remote branch by creating or reusing its local branch', async t => {
  const { tree, command } = await fixture(t);
  command('commit', '--allow-empty', '-m', 'First');
  for (const remote of ['origin', 'team/fork']) command('remote', 'add', remote, '../missing');
  for (const name of ['origin/topic', 'team/fork/topic', 'team/fork/fix/one']) command('update-ref', 'refs/remotes/' + name, 'HEAD');
  const choose = name => tree.action({ name: 'switchRemote', value: 'refs/remotes/' + name });
  await choose('team/fork/fix/one');
  assert.equal(command('branch', '--show-current'), 'fix/one');
  assert.equal(command('rev-parse', '--abbrev-ref', '@{upstream}'), 'team/fork/fix/one');
  command('branch', 'topic');
  for (const upstream of [undefined, 'origin/topic']) {
    if (upstream) command('branch', '--set-upstream-to', upstream, 'topic');
    command('switch', 'main');
    await choose('origin/topic');
    assert.equal(command('branch', '--show-current'), 'topic');
  }
  command('switch', 'main');
  await assert.rejects(choose('team/fork/topic'), /topic tracks origin\/topic/);
  assert.equal(command('branch', '--show-current'), 'main');
  await assert.rejects(tree.action({ name: 'switchRemote', value: 'refs/heads/main' }), /Choose a remote branch/);
});

test('moves lightweight and annotated tags, preserving messages and blocking stale or signed tags', async t => {
  const { tree, command } = await fixture(t);
  command('commit', '--allow-empty', '-m', 'First');
  const first = command('rev-parse', 'HEAD');
  command('tag', 'plain');
  command('tag', '-a', 'release/v1', '-m', 'Release 🌍\n\nDetails');
  const original = command('cat-file', 'tag', 'release/v1');
  command('tag', '-a', 'signed', '-m', 'Release\n\n-----BEGIN SSH SIGNATURE-----\ntest\n-----END SSH SIGNATURE-----');
  command('commit', '--allow-empty', '-m', 'Second');
  const second = command('rev-parse', 'HEAD');
  const { sources } = await tree.commitTags(second);
  assert.deepEqual(sources.map(tag => tag.signed), [false, false, true]);
  const move = tag => tree.action({ name: 'moveTag', value: tag.ref, expectedTag: tag, secondary: second });
  await move(sources[0]);
  await assert.rejects(move(sources[0]), /changed/);
  await move(sources[1]);
  await assert.rejects(move(sources[2]), /Signed/);
  assert.equal(command('rev-parse', 'plain'), second);
  assert.equal(command('rev-parse', 'release/v1^{}'), second);
  assert.equal(command('cat-file', 'tag', 'release/v1').split('\n\n').slice(1).join('\n\n'),
    original.split('\n\n').slice(1).join('\n\n'));
  assert.equal(command('rev-parse', 'signed^{}'), first);
  assert.deepEqual((await tree.commitTags(first)).tags.map(tag => tag.ref), ['refs/tags/signed']);
});

test('refuses to replace a signed remote annotation absent from the local repository', async t => {
  const { root, tree, command } = await fixture(t);
  const remote = join(root, 'published.git');
  command('init', '--bare', remote);
  command('remote', 'add', 'origin', remote);
  command('commit', '--allow-empty', '-m', 'Base');
  command('push', 'origin', 'main');
  git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'tag', '-a', 'v1', 'main',
    '-m', 'Release\n\n-----BEGIN PGP SIGNATURE-----\ntest\n-----END PGP SIGNATURE-----');
  const published = git(remote, 'rev-parse', 'refs/tags/v1');
  command('commit', '--allow-empty', '-m', 'Next');
  command('tag', 'v1');
  const commit = command('rev-parse', 'HEAD');
  await assert.rejects(tree.updateRemoteTag({ name: 'updateRemoteTag', value: 'refs/tags/v1', secondary: 'origin',
    expectedTag: { commit, object: commit } }, async () => assert.fail('Must block before confirmation')), /Signed tags/);
  assert.equal(git(remote, 'rev-parse', 'refs/tags/v1'), published);
  assert.equal(command('rev-parse', 'refs/tags/v1'), commit);
});

test('confirms each push destination and protects remote tags changed after review', async t => {
  const { root, tree, command } = await fixture(t);
  const paths = ['conflict', 'changed', 'current', 'empty'].map(name => join(root, name + '.git'));
  command('commit', '--allow-empty', '-m', 'One');
  const first = command('rev-parse', 'HEAD');
  command('tag', '-a', 'v1', '-m', 'Original');
  const old = command('rev-parse', 'v1');
  command('commit', '--allow-empty', '-m', 'Two');
  const commit = command('rev-parse', 'HEAD');
  command('remote', 'add', 'origin', paths[0]);
  for (const path of paths) {
    command('init', '--bare', path);
    command('remote', 'set-url', '--add', '--push', 'origin', path);
    command('push', path, 'main');
  }
  const value = 'refs/tags/v1';
  command('push', paths[0], value);
  git(paths[1], 'update-ref', value, first);
  await tree.action({ name: 'moveTag', value, secondary: commit, expectedTag: { object: old, commit: first } });
  const object = command('rev-parse', value);
  command('push', paths[2], value);
  const action = { name: 'updateRemoteTag', value, secondary: 'origin', expectedTag: { object, commit } };
  assert.equal(await tree.updateRemoteTag(action, async () => false), false);
  assert.equal(git(paths[0], 'rev-parse', value), old);
  const report = await tree.updateRemoteTag(action, async detail => {
    for (const path of paths) assert.ok(detail.includes(path));
    assert.ok(detail.includes(first.slice(0, 12)) && detail.includes(commit.slice(0, 12)));
    git(paths[1], 'update-ref', value, commit);
    return true;
  });
  assert.match(report, /changed.git: Failed/);
  assert.match(report, /current.git: Already current/);
  assert.deepEqual(paths.map(path => git(path, 'rev-parse', value)), [object, commit, object, object]);
});

test('deletes only reviewed remote tags and keeps local, unrelated and concurrently changed refs', async t => {
  const { root, tree, command } = await fixture(t);
  command('commit', '--allow-empty', '-m', 'First');
  const first = command('rev-parse', 'HEAD');
  command('tag', '-a', 'release', '-m', 'Release');
  command('commit', '--allow-empty', '-m', 'Next');
  const next = command('rev-parse', 'HEAD');
  const value = 'refs/tags/release';
  const object = command('rev-parse', value);
  const paths = ['fetch', 'published', 'changed', 'empty'].map(name => join(root, name + '.git'));
  command('remote', 'add', 'origin', paths[0]);
  for (const path of paths) {
    command('init', '--bare', path);
    command('push', path, 'main:refs/heads/release');
    if (path !== paths[0]) command('remote', 'set-url', '--add', '--push', 'origin', path);
    if (path !== paths[3]) command('push', path, value);
  }
  git(paths[2], 'update-ref', value, first);
  const action = { name: 'deleteRemoteTag', value, secondary: 'origin', expectedTag: { object, commit: first } };
  assert.equal(await tree.updateRemoteTag(action, async () => false), false);
  assert.equal(git(paths[1], 'rev-parse', value), object);
  const report = await tree.updateRemoteTag(action, async detail => {
    assert.match(detail, /Delete release from origin/);
    assert.match(detail, /different from local/);
    assert.match(detail, /Already absent/);
    assert.ok(!detail.includes(paths[0]));
    git(paths[2], 'update-ref', value, next);
    return true;
  });
  assert.match(report, /published.git: Deleted/);
  assert.match(report, /changed.git: Failed/);
  assert.match(report, /empty.git: Already absent/);
  assert.equal(command('rev-parse', value), object);
  assert.equal(git(paths[0], 'rev-parse', value), object);
  assert.equal(git(paths[1], 'tag', '--list'), '');
  assert.equal(git(paths[1], 'rev-parse', 'refs/heads/release'), next);
  assert.equal(git(paths[2], 'rev-parse', value), next);
});

test('checks tag objects against the selected push URLs without fetching', async t => {
  const { root, tree, command } = await fixture(t);
  const first = join(root, 'first.git');
  const second = join(root, 'second.git');
  for (const path of [first, second]) command('init', '--bare', path);
  command('remote', 'add', 'origin', first);
  command('remote', 'add', 'other', second);
  command('commit', '--allow-empty', '-m', 'Base');
  command('tag', '-a', 'v1', '-m', 'Release');
  command('tag', 'local');
  const { tags } = await tree.commitTags(command('rev-parse', 'HEAD'));
  const ref = 'refs/tags/v1';
  await tree.action({ name: 'pushTag', value: ref, secondary: 'origin' });
  assert.deepEqual(await tree.tagStatus('origin', tags), { [ref]: 'Pushed', 'refs/tags/local': 'Not pushed' });
  assert.equal((await tree.tagStatus('other', tags))[ref], 'Not pushed');
  command('remote', 'set-url', '--push', 'other', first);
  assert.equal((await tree.tagStatus('other', tags))[ref], 'Pushed');
  command('remote', 'set-url', '--add', '--push', 'other', second);
  assert.equal((await tree.tagStatus('other', tags))[ref], 'Partially pushed');
  git(first, 'update-ref', ref, command('rev-parse', 'HEAD'));
  assert.equal((await tree.tagStatus('origin', tags))[ref], 'Different on remote');
  command('remote', 'add', 'offline', join(root, 'missing.git'));
  await assert.rejects(tree.tagStatus('offline', tags));
  await assert.rejects(tree.tagStatus(first, tags));
});

test('edits tags on an older commit and keeps remote tags when deleting locally', async t => {
  const { root, tree, command } = await fixture(t);
  const remote = join(root, 'origin.git');
  command('init', '--bare', remote);
  command('remote', 'add', 'origin', remote);
  command('commit', '--allow-empty', '-m', 'First release');
  const commit = command('rev-parse', 'HEAD');
  assert.deepEqual(await tree.commitTags(commit), { subject: 'First release', tags: [], sources: [] });
  command('tag', '-a', 'release/v1', '-m', 'Release');
  command('commit', '--allow-empty', '-m', 'Next');
  command('tag', 'later');
  await tree.action({ name: 'tag', value: 'beta', secondary: commit });
  const value = 'refs/tags/release/v1';
  const object = command('rev-parse', value);
  assert.deepEqual((await tree.commitTags(commit)).tags, [
    { ref: 'refs/tags/beta', object: commit }, { ref: value, object },
  ]);
  const expectedTag = { commit, object };
  await tree.action({ name: 'pushTag', value, secondary: 'origin', expectedTag });
  await tree.action({ name: 'deleteTag', value, expectedTag });
  assert.equal(git(remote, 'show-ref'), object + ' ' + value);
  assert.deepEqual((await tree.commitTags(commit)).tags, [{ ref: 'refs/tags/beta', object: commit }]);
  command('tag', 'release/v1');
  await assert.rejects(tree.action({ name: 'deleteTag', value, expectedTag }), /changed/);
  await assert.rejects(tree.action({ name: 'pushTag', value, expectedTag, secondary: 'origin' }), /changed/);
  assert.equal(command('rev-parse', value), command('rev-parse', 'HEAD'));
});

test('pushes only the selected tag and refuses to replace a remote tag', async t => {
  const { root, tree, command } = await fixture(t);
  const remote = join(root, 'release.git');
  command('init', '--bare', remote);
  command('remote', 'add', 'release', remote);
  command('config', 'push.followTags', 'true');
  command('commit', '--allow-empty', '-m', 'Base');
  command('tag', '-a', 'other', '-m', 'Other tag');
  command('branch', 'v1');
  await tree.action({ name: 'tag', value: 'v1' });
  const action = { name: 'pushTag', value: 'refs/tags/v1', secondary: 'release' };
  await assert.rejects(tree.action({ ...action, secondary: remote }), /configured remote/);
  await assert.rejects(tree.action({ ...action, value: 'refs/heads/v1' }), /local tag/);
  await tree.action(action);
  const original = command('rev-parse', action.value);
  assert.equal(git(remote, 'show-ref'), original + ' ' + action.value);
  command('commit', '--allow-empty', '-m', 'Next');
  command('tag', '-f', 'v1');
  await assert.rejects(tree.action(action), /rejected/);
  assert.equal(git(remote, 'rev-parse', action.value), original);
});

test('publishes and syncs through a local remote and recognizes a linked worktree', async t => {
  const { root, tree, write, command } = await fixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'warden-remote-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const remote = join(directory, 'remote.git');
  const peer = join(directory, 'peer');
  git(directory, 'init', '--bare', '-b', 'main', remote);
  await write('hello.txt', 'hello\n');
  command('add', '.');
  command('commit', '-m', 'Base');
  await tree.action({ name: 'addRemote', value: 'origin', secondary: remote });
  assert.equal((await tree.snapshot()).remotes[0].fetch, remote);
  await tree.action({ name: 'publish', value: 'origin' });
  await mkdir(peer);
  await new Git().run(peer, ['clone', '--', remote, peer]);
  git(peer, 'config', 'user.email', 'warden@example.test');
  git(peer, 'config', 'user.name', 'Warden Test');
  await writeFile(join(peer, 'incoming.txt'), 'incoming\n');
  git(peer, 'add', '.');
  git(peer, 'commit', '-m', 'Incoming');
  git(peer, 'push');
  await tree.action({ name: 'fetch' });
  assert.equal((await tree.snapshot()).behind, 1);
  await tree.action({ name: 'pull' });
  await write('hello.txt', 'updated\n');
  command('commit', '-am', 'Update');
  const destination = (await tree.snapshot()).pushTarget;
  await tree.action({ name: 'push', value: destination.remote, secondary: destination.ref });
  assert.equal((await tree.snapshot()).ahead, 0);
  const linked = join(directory, 'linked');
  git(root, 'worktree', 'add', '-b', 'linked', linked);
  const second = await new Git().open(linked);
  assert.equal(second.common, tree.common);
  assert.equal((await second.snapshot()).branch, 'linked');
});

test('fetches, pulls and pushes with a chosen remote without changing the upstream', async t => {
  const { tree, write, command } = await fixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'warden-chosen-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [origin, fork, peer] = ['origin.git', 'fork.git', 'peer'].map(name => join(directory, name));
  for (const [name, path] of [['origin', origin], ['fork', fork]]) {
    git(directory, 'init', '--bare', '-b', 'main', path);
    await tree.action({ name: 'addRemote', value: name, secondary: path });
  }
  await write('base.txt', 'base\n');
  command('add', '.');
  command('commit', '-m', 'Base');
  // The upstream has a different name, so origin uses it and fork uses the local name.
  command('push', '-u', 'origin', 'main:trunk');
  await tree.action({ name: 'push', value: 'fork', branch: 'main' });
  assert.equal(git(fork, 'rev-parse', 'main'), command('rev-parse', 'HEAD'));
  assert.equal((await tree.snapshot()).upstream, 'origin/trunk');

  git(directory, 'clone', fork, peer);
  git(peer, 'config', 'user.email', 'warden@example.test');
  git(peer, 'config', 'user.name', 'Warden Test');
  const incoming = subject => {
    git(peer, 'commit', '--allow-empty', '-m', subject);
    git(peer, 'push');
    return git(peer, 'rev-parse', 'HEAD');
  };
  const first = incoming('First');
  const originRef = command('rev-parse', 'refs/remotes/origin/trunk');
  git(origin, 'update-ref', 'refs/heads/other', originRef);
  await tree.action({ name: 'fetch', value: 'fork' });
  assert.equal(command('rev-parse', 'refs/remotes/fork/main'), first);
  assert.equal(command('for-each-ref', 'refs/remotes/origin/other'), '');
  await tree.action({ name: 'pull', value: 'fork', branch: 'main' });
  assert.equal(command('rev-parse', 'HEAD'), first);
  await tree.action({ name: 'push', value: 'origin', branch: 'main' });
  assert.equal(git(origin, 'rev-parse', 'trunk'), first);
  assert.equal(git(origin, 'for-each-ref', 'refs/heads/main'), '');
  await tree.action({ name: 'pull', value: 'origin', branch: 'main' });

  command('commit', '--allow-empty', '-m', 'Local');
  const second = incoming('Second');
  await assert.rejects(tree.action({ name: 'pull', value: 'fork' }), /fast-forward/i);
  await tree.action({ name: 'pullMerge', value: 'fork' });
  assert.equal(command('rev-parse', 'HEAD^2'), second);
  command('reset', '--hard', 'HEAD^1');
  await tree.action({ name: 'pullRebase', value: 'fork' });
  assert.equal(command('rev-parse', 'HEAD^'), second);
  assert.equal((await tree.snapshot()).upstream, 'origin/trunk');

  for (const name of ['fetch', 'pull', 'push']) {
    await assert.rejects(tree.action({ name, value: 'missing' }), /Choose a configured remote/);
  }
  for (const name of ['pull', 'push']) {
    await assert.rejects(tree.action({ name, value: 'fork', branch: 'elsewhere' }), /active branch changed/);
  }
});

test('handles stash operations and multiple entries', async t => {
  const { tree, write, command } = await fixture(t);
  await write('work.txt', 'base\n');
  command('add', '.');
  command('commit', '-m', 'Base');
  await write('work.txt', 'one\n');
  await tree.action({ name: 'stash', value: 'first' });
  await write('work.txt', 'two\n');
  await tree.action({ name: 'stash', value: 'second' });
  const { stashes } = await tree.snapshot();
  assert.deepEqual(stashes.map(item => item.id), ['stash@{0}', 'stash@{1}']);
  await tree.action({ name: 'stashDrop', value: 'stash@{1}' });
  await tree.action({ name: 'stashPop', value: 'stash@{0}' });
  assert.equal((await tree.snapshot()).stashes.length, 0);
  assert.match(command('diff'), /\+two/);
});

test('surfaces hooks and non-fast-forward failures and allows an explicit merge', async t => {
  const { root, tree, write, command } = await fixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'warden-diverged-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const remote = join(directory, 'remote.git');
  const peer = join(directory, 'peer');
  git(directory, 'init', '--bare', '-b', 'main', remote);
  await write('base.txt', 'base\n');
  command('add', '.');
  command('commit', '-m', 'Base');
  await tree.action({ name: 'addRemote', value: 'origin', secondary: remote });
  await tree.action({ name: 'publish', value: 'origin', branch: 'main' });
  git(directory, 'clone', remote, peer);
  git(peer, 'config', 'user.email', 'warden@example.test');
  git(peer, 'config', 'user.name', 'Warden Test');
  const hook = join(root, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, '#!/bin/sh\nprintf "warden fixture hook rejected commit\\n"\nexit 1\n', { mode: 0o755 });
  await write('local.txt', 'local only\n');
  command('add', '.');
  await assert.rejects(tree.action({ name: 'commit', value: 'Must fail' }, () => {}), /fixture hook rejected/);
  await rm(hook);
  await tree.action({ name: 'commit', value: 'Local commit' });
  await writeFile(join(peer, 'peer.txt'), 'peer only\n');
  git(peer, 'add', '.');
  git(peer, 'commit', '-m', 'Peer commit');
  git(peer, 'push');
  await assert.rejects(tree.action({ name: 'push', value: 'origin', secondary: 'refs/heads/main' }), /rejected/);
  await assert.rejects(tree.action({ name: 'pull' }), /fast-forward/i);
  const diverged = await tree.snapshot();
  assert.equal(diverged.ahead, 1);
  assert.equal(diverged.behind, 1);
  await tree.action({ name: 'pullMerge' });
  assert.equal((await tree.snapshot()).behind, 0);
  assert.match(command('show', 'HEAD:peer.txt'), /peer only/);
});

test('reports a missing Git executable', async t => {
  const { root } = await fixture(t);
  await assert.rejects(new Git(join(root, 'missing-git')).open(root), /Choose an installed Git executable/);
});

test('history and searches follow the selected worktree HEAD', async t => {
  const { tree, command } = await fixture(t);
  assert.deepEqual(await tree.history(), []);
  command('commit', '--allow-empty', '-m', 'Base');
  const folder = await mkdtemp(join(tmpdir(), 'warden-history-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  command('worktree', 'add', '-b', 'release/1.0', folder);
  const linked = await new Git().open(folder);
  git(folder, 'commit', '--allow-empty', '-m', 'Release only');
  command('commit', '--allow-empty', '-m', 'Main only');
  assert.deepEqual((await linked.history()).map(item => item.subject), ['Release only', 'Base']);
  assert.deepEqual((await tree.history()).map(item => item.subject), ['Main only', 'Base']);
  assert.deepEqual(await linked.history(undefined, 150, { kind: 'message', query: 'Main only' }), []);
});

test('lists worktrees and isolates staged changes for identical paths', async t => {
  const { tree, write, command } = await fixture(t);
  await write('shared.txt', 'base\n');
  command('add', '.');
  command('commit', '-m', 'Base');
  const folder = await mkdtemp(join(tmpdir(), 'warden linked-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  command('worktree', 'add', '-b', 'feature/test', folder);
  const linked = await new Git().open(folder);
  assert.deepEqual((await linked.worktrees()).map(({ path, branch }) => ({ path, branch })), [
    { path: tree.repo.path, branch: 'main' }, { path: linked.repo.path, branch: 'feature/test' },
  ]);
  await write('shared.txt', 'main edit\n');
  await writeFile(join(folder, 'shared.txt'), 'linked edit\n');
  await linked.action({ name: 'stage', change: (await linked.status()).changes[0] });
  await writeFile(join(folder, 'shared.txt'), 'second edit\n');
  assert.equal(await linked.changeCount(), 1);
  assert.deepEqual((await linked.status()).changes.map(item => item.area), ['staged', 'unstaged']);
  assert.equal(command('show', ':shared.txt'), 'base');
  assert.equal(git(folder, 'show', ':shared.txt'), 'linked edit');
  git(folder, 'switch', '--detach');
  assert.match((await tree.worktrees())[1].branch, /^Detached HEAD [a-f0-9]{8}$/);
});

test('creates and removes worktrees safely and only deletes merged branches on request', async t => {
  const { tree, command, write } = await fixture(t);
  await write('.gitignore', '.env\n');
  command('add', '.');
  command('commit', '-m', 'Start');
  const base = await mkdtemp(join(tmpdir(), 'warden worktrees-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const folder = join(base, 'new tree');
  const path = await tree.createWorktree({ path: folder, branch: 'feature/new', start: 'HEAD' });
  const inspect = () => tree.inspectRemoval(path, 'identity');
  assert.equal((await inspect()).merged, true);
  await assert.rejects(tree.inspectRemoval(tree.repo.path, 'identity'), /unlocked linked/);
  await assert.rejects(tree.createWorktree({ path: join(base, 'duplicate'), branch: 'feature/new' }), /already open/);
  const clean = await inspect();
  command('worktree', 'lock', path);
  await assert.rejects(tree.removeWorktree(clean, 'identity', false), /unlocked linked/);
  command('worktree', 'unlock', path);
  await writeFile(join(path, '.env'), 'local');
  await assert.rejects(tree.removeWorktree(clean, 'identity', false), /changed/);
  const ignored = await inspect();
  assert.deepEqual(ignored.ignored, ['.env']);
  await tree.removeWorktree(ignored, 'identity', false);
  assert.equal(command('branch', '--list', 'feature/new'), 'feature/new');
  await tree.createWorktree({ path, branch: 'feature/new' });
  await tree.removeWorktree(await inspect(), 'identity', true);
  assert.equal(command('branch', '--list', 'feature/new'), '');
  await tree.createWorktree({ path, branch: 'other', start: 'refs/heads/main' });
  const before = await inspect();
  await writeFile(join(path, 'new.txt'), 'keep');
  await assert.rejects(tree.removeWorktree(before, 'identity', false), /commit, stash/);
  git(path, 'add', '.');
  await assert.rejects(inspect(), /commit, stash/);
  git(path, 'commit', '-m', 'Work');
  const unmerged = await inspect();
  assert.equal(unmerged.merged, false);
  await assert.rejects(tree.removeWorktree(unmerged, 'identity', true), /changed/);
  await tree.removeWorktree(unmerged, 'identity', false);
  assert.equal(command('branch', '--list', 'other'), 'other');
});

test('finds files whose shown diff matches, across staged, unstaged, untracked and history', async t => {
  const { tree, write, command } = await fixture(t);
  const options = (query, extra = {}) => ({ query, caseSensitive: false, regex: false, ...extra });
  const keys = matches => matches.map(match => match.area + ':' + match.path).sort();
  await write('kept.txt', 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\ntheta\n');
  await write('gone.txt', 'needle removed\n');
  await write('old name.txt', 'renamed body\nline two\nline three\n');
  command('add', '.');
  command('commit', '-m', 'Initial');
  await write('kept.txt', 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\nNEEDLE\n');
  command('rm', '-q', 'gone.txt');
  command('mv', 'old name.txt', 'new ü name.txt');
  await write('fresh.txt', 'no trailing needle');
  await write('other.txt', 'nothing here\n');

  assert.deepEqual(keys(await tree.searchChanges(options('needle'))),
    ['staged:gone.txt', 'unstaged:kept.txt', 'untracked:fresh.txt']);
  assert.deepEqual(keys(await tree.searchChanges(options('needle', { caseSensitive: true }))),
    ['staged:gone.txt', 'untracked:fresh.txt']);
  // Context lines shown in the review pane count, but lines outside the three lines of context do not.
  assert.deepEqual(keys(await tree.searchChanges(options('epsilon'))), ['unstaged:kept.txt']);
  assert.deepEqual(keys(await tree.searchChanges(options('alpha'))), []);
  assert.deepEqual(keys(await tree.searchChanges(options('No newline'))), ['untracked:fresh.txt']);
  assert.deepEqual(keys(await tree.searchChanges(options('^ne+dle$', { regex: true }))), ['unstaged:kept.txt']);
  assert.deepEqual(await tree.searchChanges(options('')), []);
  await assert.rejects(tree.searchChanges(options('(', { regex: true })), /Invalid pattern/);

  command('add', '.');
  command('commit', '-m', 'Second');
  const head = command('rev-parse', 'HEAD');
  const parent = command('rev-parse', 'HEAD~1');
  assert.deepEqual(keys(await tree.searchChanges(options('needle'), { base: parent, target: head })),
    ['history:fresh.txt', 'history:gone.txt', 'history:kept.txt']);
  assert.deepEqual(keys(await tree.searchChanges(options('renamed body'), { target: parent })), ['history:old name.txt']);
});

test('searches history in Git by message, author and added or removed text', async t => {
  const { tree, write, command } = await fixture(t);
  const subjects = async (search, path) => (await tree.history(path, 150, search)).map(commit => commit.subject);
  await write('a.txt', 'first value\n');
  command('add', '.');
  command('commit', '-m', 'Add a file', '-m', 'Body mentions the [Widget].');
  await write('a.txt', 'first value\nNeedle (literal)\n');
  command('add', '.');
  command('-c', 'user.name=Other Person', '-c', 'user.email=other@example.test', 'commit', '-m', 'Second change');
  await write('a.txt', 'first value\nNeedle (literal)\ncontext only\n');
  await write('b.txt', 'unrelated\n');
  command('add', '.');
  command('commit', '-m', 'Third change');
  await write('a.txt', 'first value\ncontext only\n');
  command('add', '.');
  command('commit', '-m', 'Remove the needle');

  assert.deepEqual(await subjects({ kind: 'message', query: '[widget]' }), ['Add a file']);
  assert.deepEqual(await subjects({ kind: 'message', query: 'CHANGE' }), ['Third change', 'Second change']);
  assert.deepEqual(await subjects({ kind: 'author', query: 'other@EXAMPLE' }), ['Second change']);
  assert.deepEqual(await subjects({ kind: 'author', query: 'other person' }), ['Second change']);
  assert.deepEqual(await subjects({ kind: 'changes', query: 'needle (literal)' }), ['Remove the needle', 'Second change']);
  assert.deepEqual(await subjects({ kind: 'changes', query: 'unrelated' }, 'b.txt'), ['Third change']);
  assert.deepEqual(await subjects({ kind: 'changes', query: '  ' }), ['Remove the needle', 'Third change', 'Second change', 'Add a file']);
  assert.deepEqual(await subjects({ kind: 'message', query: 'nothing matches this' }), []);
  await assert.rejects(tree.history(undefined, 150, { kind: 'message', query: 'a\nb' }), /line breaks/);
});

test('builds escaped ignore suggestions relative to the chosen ignore file', () => {
  const { escapeIgnore, ignoreSuggestions, rootIgnorePattern, appendIgnore, checkIgnorePatterns } = require('../dist/git.cjs');
  assert.equal(escapeIgnore('[draft]*?.md'), '\\[draft]\\*\\?.md');
  assert.equal(escapeIgnore('#notes'), '\\#notes');
  assert.equal(escapeIgnore('!keep'), '\\!keep');
  assert.equal(escapeIgnore('space  '), 'space\\ \\ ');
  assert.deepEqual(ignoreSuggestions(['src/app/debug.log'], ''), {
    file: ['/src/app/debug.log'], name: ['debug.log'], extension: ['*.log'], folders: ['/src/app/', '/src/'],
  });
  assert.deepEqual(ignoreSuggestions(['src/app/a.log', 'src/b.txt'], 'src'), {
    file: ['/app/a.log', '/b.txt'], name: ['a.log', 'b.txt'], extension: [], folders: [],
  });
  assert.deepEqual(ignoreSuggestions(['.env'], '').extension, []);
  assert.equal(rootIgnorePattern('*.log', 'src'), '/src/**/*.log');
  assert.equal(rootIgnorePattern('/app/a.log', 'src'), '/src/app/a.log');
  assert.equal(rootIgnorePattern('build/', 'src'), '/src/**/build/');
  assert.equal(rootIgnorePattern('!keep.log', 'src'), '!/src/**/keep.log');
  assert.equal(appendIgnore('', ['a']), 'a\n');
  assert.equal(appendIgnore('x', ['a', 'x']), 'x\na\n');
  assert.equal(appendIgnore('x\r\n', ['a', 'a']), 'x\r\na\r\n');
  assert.equal(appendIgnore('a\n', ['a']), 'a\n');
  assert.throws(() => checkIgnorePatterns(['a\nb']), /one pattern/);
  assert.throws(() => checkIgnorePatterns(['  ']), /blank/);
  assert.throws(() => checkIgnorePatterns(['# x']), /#/);
  assert.throws(() => checkIgnorePatterns([]), /at least one/);
});

test('ignores untracked files in the root, a nested .gitignore, or the local exclude file', async t => {
  const { root, tree, write, command, change } = await fixture(t);
  await mkdir(join(root, 'src/app'), { recursive: true });
  await write('src/.gitignore', 'old\r\n');
  await write('src/app/[x].log', 'x');
  await write('src/app/other.log', 'y');
  await write('top.log', 'z');
  const selected = [await change('src/app/[x].log', 'untracked')];
  const targets = await tree.ignoreTargets(selected);
  assert.deepEqual(targets.map(item => item.path), ['.gitignore', 'src/.gitignore', 'local']);
  assert.equal(targets[0].exists, false);

  const preview = await tree.ignorePreview(selected, { target: 'src/.gitignore', patterns: ['*.log'], untrack: false });
  assert.deepEqual(preview.hidden.sort(), ['src/app/[x].log', 'src/app/other.log']);
  assert.deepEqual(preview.unmatched, []);
  const exact = await tree.ignorePreview(selected, { target: '.gitignore', patterns: ['/src/app/\\[x].log'], untrack: false });
  assert.deepEqual(exact.hidden, ['src/app/[x].log']);
  const folder = await tree.ignorePreview(selected, { target: '.gitignore', patterns: ['/src/'], untrack: false });
  assert.equal(folder.hiddenCount, 3);
  const miss = await tree.ignorePreview(selected, { target: '.gitignore', patterns: ['nothing'], untrack: false });
  assert.deepEqual(miss.unmatched, ['src/app/[x].log']);

  await tree.action({ name: 'ignore', changes: selected, ignore: { target: 'src/.gitignore', patterns: ['*.log'], untrack: false } });
  assert.equal(await readFile(join(root, 'src/.gitignore'), 'utf8'), 'old\r\n*.log\r\n');
  assert.equal(await change('src/app/other.log', 'untracked'), undefined);
  assert.ok(await change('top.log', 'untracked'));

  await tree.action({ name: 'ignore', changes: [await change('top.log', 'untracked')],
    ignore: { target: 'local', patterns: ['/top.log'], untrack: false } });
  assert.match(await readFile(join(root, '.git/info/exclude'), 'utf8'), /\n\/top\.log\n$/);
  assert.equal(command('status', '--porcelain', '--untracked-files=all'), '?? src/.gitignore');

  await write('a.txt', 'a');
  const other = [await change('a.txt', 'untracked')];
  await assert.rejects(tree.action({ name: 'ignore', changes: other, ignore: { target: 'src/.gitignore', patterns: ['a.txt'], untrack: false } }),
    /folder that contains/);
  await assert.rejects(tree.action({ name: 'ignore', changes: other, ignore: { target: '.gitignore', patterns: ['a\nb'], untrack: false } }),
    /one pattern/);
});

test('stops tracking selected files only when asked', async t => {
  const { root, tree, write, command, change } = await fixture(t);
  await write('settings.json', '{}');
  await write('keep.json', '{}');
  command('add', '.');
  command('commit', '-m', 'init');
  await write('settings.json', '{"local":true}');
  await write('keep.json', '{"x":1}');
  const selected = [await change('settings.json', 'unstaged')];
  const preview = await tree.ignorePreview(selected, { target: '.gitignore', patterns: ['*.json'], untrack: false });
  assert.deepEqual(preview.tracked, ['settings.json']);
  assert.equal(preview.otherTracked, 1);
  assert.equal(preview.hiddenCount, 0);

  await tree.action({ name: 'ignore', changes: selected, ignore: { target: '.gitignore', patterns: ['/settings.json'], untrack: false } });
  assert.ok(await change('settings.json', 'unstaged'));
  const again = [await change('settings.json', 'unstaged')];
  await tree.action({ name: 'ignore', changes: again, ignore: { target: '.gitignore', patterns: ['/settings.json'], untrack: true } });
  assert.equal(await readFile(join(root, '.gitignore'), 'utf8'), '/settings.json\n');
  assert.equal(await readFile(join(root, 'settings.json'), 'utf8'), '{"local":true}');
  assert.equal(command('diff', '--cached', '--name-status'), 'D\tsettings.json');
  assert.equal(await change('settings.json', 'untracked'), undefined);
});

test('aborting a read leaves other requests on the same repository usable', async t => {
  const { tree } = await fixture(t);
  const controller = new AbortController();
  const read = tree.forRead(controller.signal);
  const pending = read.status();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(read.history(), { name: 'AbortError' });
  assert.deepEqual(await tree.history(), []);
});

test('finds the local default branch from a remote HEAD or a conventional name', async t => {
  const { tree, write, command } = await fixture(t);
  const found = async () => (await tree.snapshot()).defaultBranch;
  assert.equal(await found(), undefined);
  await write('file.txt', 'one\n');
  command('add', '.');
  command('commit', '-m', 'first');
  command('branch', 'release');
  command('branch', 'fork-default');
  assert.equal(await found(), 'main');
  const remoteHead = (remote, name) => {
    command('update-ref', `refs/remotes/${remote}/${name}`, 'HEAD');
    command('symbolic-ref', `refs/remotes/${remote}/HEAD`, `refs/remotes/${remote}/${name}`);
  };
  remoteHead('fork', 'fork-default');
  assert.equal(await found(), 'fork-default');
  remoteHead('origin', 'release');
  assert.equal(await found(), 'release');
  command('checkout', 'release');
  command('branch', '-D', 'main', 'fork-default');
  assert.equal(await found(), 'release');
  command('branch', '-m', 'release', 'topic');
  assert.equal(await found(), undefined);
});

test('snapshot and history reads stay within their process budgets', async t => {
  const { tree, write, command } = await fixture(t);
  for (const name of ['origin', 'secondary']) command('remote', 'add', name, '../' + name);
  command('config', 'branch.main.remote', 'secondary');
  command('config', 'branch.main.merge', 'refs/heads/trunk');
  for (const value of ['first', 'second']) {
    await write('read.txt', value + '\n');
    command('add', '.');
    command('commit', '-m', value);
  }
  const run = tree.run.bind(tree);
  const calls = [];
  tree.run = (args, options) => { calls.push(args[0]); return run(args, options); };
  const snapshot = await tree.snapshot();
  assert.deepEqual(snapshot.pushTarget, { remote: 'secondary', ref: 'refs/heads/trunk' });
  assert.ok(calls.length <= 5, calls.join(', '));
  calls.length = 0;
  await tree.history();
  assert.deepEqual(calls, ['log']);
  const review = await tree.review('HEAD');
  calls.length = 0;
  const diff = await tree.diff(review.changes[0], review.comparison);
  assert.equal(diff.kind, 'text');
  assert.ok(calls.length <= 3, calls.join(', '));
  assert.deepEqual(diff.hunks[0].lines, ['-first', '+second']);
});
