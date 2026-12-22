const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { Git } = require('../dist/git.cjs');
const { defaultCatalog, runAgentAction } = require('../dist/agent.cjs');
const { branchKey, forgetCodebase, blastCacheLimit, blastResult, codebase, DiskFifoCache, estimateSize, FifoCache, isBlastResult, measure, parseBlastReply } = require('../dist/blast.cjs');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'warden-blast-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = join(root, 'work');
  git(root, 'init', '-q', '-b', 'main', work);
  git(work, 'config', 'user.email', 'blast@example.test');
  git(work, 'config', 'user.name', 'Blast Test');
  git(work, 'config', 'core.autocrlf', 'false');
  await writeFile(join(work, 'routes.js'), 'export const north = 8.4;\nexport const south = 3.1;\n');
  await writeFile(join(work, 'map.js'), "import { north } from './routes.js';\nexport const label = `North ${north} km`;\n");
  await writeFile(join(work, 'README.md'), '# Atlas\n\nTrail data.\n\nMore soon.\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'Start the atlas');
  git(work, 'switch', '-qc', 'ridge');
  await writeFile(join(work, 'routes.js'), 'export const north = 9.2;\nexport const south = 3.1;\n');
  git(work, 'commit', '-qam', 'Lengthen the north route');
  return { root, work, tree: await new Git().open(work) };
}

test('the cache drops the oldest entries once it passes its limit', () => {
  const cache = new FifoCache(100, value => value.size);
  cache.set('a', { size: 40 });
  cache.set('b', { size: 40 });
  assert.deepEqual(cache.set('c', { size: 40 }), ['a']);
  assert.equal(cache.get('a'), undefined, 'the first entry went first');
  assert.deepEqual(cache.stats(), { entries: 2, bytes: 80, limit: 100 });
  cache.get('b');
  cache.set('d', { size: 40 });
  assert.equal(cache.get('b'), undefined, 'reading an entry does not keep it longer');
  cache.set('c', { size: 10 });
  assert.equal(cache.stats().bytes, 50, 'replacing an entry counts only its new size');
  cache.set('huge', { size: 101 });
  assert.equal(cache.get('huge'), undefined, 'an entry larger than the limit is not kept');
  assert.equal(cache.stats().entries, 2);
  assert.equal(estimateSize({ text: 'ab' }), Math.ceil(Buffer.byteLength('{"text":"ab"}') * 1.5));
});

test('the cache keeps a copy on disk that survives a restart and shares the 100 MB limit', async t => {
  assert.equal(blastCacheLimit, 100 * 1024 * 1024);
  const folder = await mkdtemp(join(tmpdir(), 'warden-cache-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const key = letter => letter.repeat(64);
  const result = (agent, size = 0) => ({ risk: 30, summary: 'x'.repeat(size), reasons: [], dependents: [], reachLines: 1, reachFiles: 1, agent, createdAt: 1 });
  const files = async () => (await readdir(folder)).sort();
  const first = new DiskFifoCache(folder, 1000, isBlastResult, value => value.summary.length);
  await first.set(key('a'), result('A', 400));
  await first.set(key('b'), result('B', 400));
  await first.set(key('c'), result('C', 400));
  assert.deepEqual(await files(), [key('b') + '.json', key('c') + '.json'], 'the dropped graph is deleted from disk');
  await writeFile(join(folder, key('d') + '.json'), '{"order": 1, "value": {"risk": "high"}}');
  await writeFile(join(folder, 'notes.txt'), 'Not a graph');

  const second = new DiskFifoCache(folder, 1000, isBlastResult, value => value.summary.length);
  assert.equal((await second.get(key('b'))).agent, 'B', 'read back after a restart');
  assert.equal(await second.get(key('d')), undefined, 'an invalid file is ignored');
  assert.deepEqual(second.stats(), { entries: 2, bytes: 800, limit: 1000 });
  assert.deepEqual(await files(), [key('b') + '.json', key('c') + '.json', 'notes.txt'], 'the invalid file is deleted and other files are left alone');
  await second.set(key('e'), result('E', 400));
  assert.equal(await second.get(key('b')), undefined, 'the oldest graph from before the restart goes first');
  assert.deepEqual(await files(), [key('c') + '.json', key('e') + '.json', 'notes.txt']);

  const smaller = new DiskFifoCache(folder, 500, isBlastResult, value => value.summary.length);
  assert.equal((await smaller.get(key('e'))).agent, 'E', 'a lower limit keeps the newest graphs');
  assert.equal(await smaller.get(key('c')), undefined);
  assert.deepEqual(await files(), [key('e') + '.json', 'notes.txt']);
  await assert.rejects(smaller.set('../escape', result('X')), /Invalid cache key/);
  assert.equal(smaller.stats().entries, 1, 'an invalid key is refused before it reaches memory');
  assert.equal(isBlastResult({ ...result('A'), risk: 101 }), false);
});

test('the agent reply is read from JSON, with or without a code fence', () => {
  const reply = parseBlastReply('Here it is:\n```json\n{"risk": 140.6, "summary": " Small. ", "reasons": ["One", 4, ""], ' +
    '"dependents": [{"path": "./map.js", "reason": "Imports north"}, {"reason": "no path"}]}\n```');
  assert.deepEqual(reply, { risk: 100, summary: 'Small.', reasons: ['One'], dependents: [{ path: 'map.js', reason: 'Imports north' }] });
  assert.equal(parseBlastReply('{"risk": -3}').risk, 0);
  assert.throws(() => parseBlastReply('No idea.'), /did not reply with a blast radius/);
  assert.throws(() => parseBlastReply('{"risk": }'), /not valid JSON/);
  assert.throws(() => parseBlastReply('{"summary": "x"}'), /no risk score/);
});

test('Git measures the branch, the working tree, a commit, a file and a hunk', async t => {
  const { work, tree } = await fixture(t);
  const base = await codebase(tree);
  assert.equal(base.totalFiles, 3);
  assert.equal(base.totalLines, 2 + 2 + 5);

  const branch = await measure(tree, { level: 'branch' }, 'salt');
  assert.equal(branch.measure.scope, 'ridge compared with main (1 commit)');
  assert.equal(branch.measure.changedFiles, 1);
  assert.equal(branch.measure.changedLines, 2, 'one line removed and one added');
  assert.match(branch.files, /^- routes\.js \(2 changed lines\)$/);
  assert.match(branch.diff, /\+export const north = 9\.2;/);
  assert.equal((await measure(tree, { level: 'branch' }, 'salt')).measure.key, branch.measure.key, 'the same change has the same key');
  assert.notEqual((await measure(tree, { level: 'branch' }, 'other agent')).measure.key, branch.measure.key);

  await assert.rejects(measure(tree, { level: 'working' }, 'salt'), /no uncommitted changes/);
  await writeFile(join(work, 'README.md'), '# Atlas\n\nTrail data for hikers.\n\nMore soon.\n');
  await writeFile(join(work, 'notes.md'), 'Bring water.\nBring a map.\n');
  const working = await measure(tree, { level: 'working' }, 'salt');
  assert.equal(working.measure.changedFiles, 2);
  assert.equal(working.measure.changedLines, 2 + 2, 'two README lines and two new lines');
  assert.match(working.files, /notes\.md \(2 changed lines, new untracked file\)/);
  await writeFile(join(work, 'notes.md'), 'Bring water.\n');
  assert.notEqual((await measure(tree, { level: 'working' }, 'salt')).measure.key, working.measure.key, 'editing an untracked file changes the key');

  const head = git(work, 'rev-parse', 'HEAD'), parent = git(work, 'rev-parse', 'HEAD~1');
  const commit = await measure(tree, { level: 'commit', comparison: { base: parent, target: head } }, 'salt');
  assert.match(commit.measure.scope, /^commit [0-9a-f]+ Lengthen the north route$/);
  assert.equal(commit.measure.key, (await measure(tree, { level: 'commit', comparison: { base: parent, target: head } }, 'salt')).measure.key);

  const file = await measure(tree, { level: 'file', change: { area: 'unstaged', path: 'README.md', status: 'M' } }, 'salt');
  assert.equal(file.measure.scope, 'README.md (uncommitted)');
  assert.equal(file.measure.changedLines, 2);
  const hunk = await measure(tree, {
    level: 'hunk', change: { area: 'history', path: 'routes.js', status: 'M' }, comparison: { base: parent, target: head },
    hunk: '@@ -1,2 +1,2 @@\n-export const north = 8.4;\n+export const north = 9.2;\n export const south = 3.1;',
  }, 'salt');
  assert.equal(hunk.measure.scope, `routes.js lines 1–2 (in ${head.slice(0, 8)})`);
  assert.equal(hunk.measure.changedLines, 2);
  await assert.rejects(measure(tree, { level: 'file', change: { area: 'unstaged', path: '../secret', status: 'M' } }, 'salt'), /Invalid repository path/);
  await assert.rejects(measure(tree, { level: 'hunk', change: { area: 'unstaged', path: 'README.md', status: 'M' }, hunk: 'nope' }, 'salt'), /on a hunk/);

  git(work, 'switch', '-qc', 'empty', 'main');
  await assert.rejects(measure(tree, { level: 'branch' }, 'salt'), /empty has no commits that aren’t on main/);
  git(work, 'switch', '-q', 'main');
  await assert.rejects(measure(tree, { level: 'branch' }, 'salt'), /main is the main branch, so there is no branch to measure/);
});

test('a branch can be compared with the main branch of a chosen remote', async t => {
  const { work, tree } = await fixture(t);
  const main = git(work, 'rev-parse', 'main'), ridge = git(work, 'rev-parse', 'ridge');
  for (const name of ['origin', 'project']) git(work, 'remote', 'add', name, join(work, '..', name + '.git'));
  const scope = async remote => (await measure(tree, { level: 'branch', remote }, 'salt')).measure.scope;
  await assert.rejects(scope('project'), /Could not find the main branch of project\. Fetch from project first/);
  git(work, 'update-ref', 'refs/remotes/origin/main', main);
  git(work, 'commit', '-q', '--allow-empty', '-m', 'Rest day');
  git(work, 'update-ref', 'refs/remotes/project/master', main);
  assert.equal(await scope(), 'ridge compared with origin/main (2 commits)');
  assert.equal(await scope('project'), 'ridge compared with project/master (2 commits)');
  await assert.rejects(scope('missing'), /Choose a configured remote/);

  // On the main branch itself, a chosen remote still gives a comparison.
  git(work, 'switch', '-q', 'main');
  git(work, 'reset', '-q', '--hard', ridge);
  assert.equal(await scope('project'), 'main compared with project/master (1 commit)');
  git(work, 'update-ref', 'refs/remotes/project/main', ridge);
  await assert.rejects(scope('project'), /main has no commits that aren’t on project\/main/);
});

test('the estimate counts dependents that exist and are not already changed', async t => {
  const { tree } = await fixture(t);
  const measurement = await measure(tree, { level: 'branch' }, 'salt');
  const reply = JSON.stringify({ risk: 42, summary: 'The map label shows the new distance.', reasons: ['map.js reads north'],
    dependents: [{ path: 'map.js', reason: 'Imports north' }, { path: 'routes.js', reason: 'Changed' }, { path: 'gone.js', reason: 'Missing' }, { path: 'map.js', reason: 'Again' }] });
  const result = blastResult(reply, measurement, await codebase(tree), 'Test agent', 1000);
  assert.deepEqual(result.dependents, [{ path: 'map.js', reason: 'Imports north', lines: 2 }]);
  assert.equal(result.reachFiles, 2);
  assert.equal(result.reachLines, 2 + 2, 'all of routes.js and map.js');
  assert.equal(result.risk, 42);
  assert.equal(result.createdAt, 1000);
});

test('the Blast radius action sends the measured change and returns the raw reply', async t => {
  const { root, tree } = await fixture(t);
  const script = join(root, 'agent.cjs');
  await writeFile(script, `
    const prompt = require('node:fs').readFileSync(0, 'utf8');
    require('node:fs').writeFileSync(${JSON.stringify(join(root, 'prompt.txt'))}, prompt);
    console.log(JSON.stringify({ risk: 20, summary: 'Fine.', reasons: [], dependents: [] }));
  `);
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
  const action = defaultCatalog.actions.find(item => item.name === 'Blast radius');
  const measurement = await measure(tree, { level: 'branch' }, 'salt');
  const run = values => runAgentAction({
    tree, action, values, signal: new AbortController().signal, env: process.env, lock: operation => operation(),
    agent: { name: 'Test agent', edit: command, read: command }, emit: () => {},
  });
  const result = await run({ scope: measurement.measure.scope, changedFiles: measurement.files, diff: measurement.diff });
  assert.equal(result.status, 'done', result.message);
  assert.equal(result.message, 'The blast radius is ready.');
  assert.equal(result.answer, undefined, 'the JSON is not shown as an answer');
  assert.equal(parseBlastReply(result.blastReply).risk, 20);
  const prompt = require('node:fs').readFileSync(join(root, 'prompt.txt'), 'utf8');
  assert.match(prompt, /^Estimate the blast radius of this change: ridge compared with main \(1 commit\)\./);
  assert.match(prompt, /- routes\.js \(2 changed lines\)/);
  assert.match(prompt, /\+export const north = 9\.2;/);
  assert.match((await run(undefined)).message, /Start this action from the Blast radius tab/);
});

test('branch badge finds a saved graph without loading the working tree or patch', async t => {
  const { tree, work } = await fixture(t);
  const { measure: graph } = await measure(tree, { level: 'branch' }, 'salt');
  const previous = codebase(tree);
  forgetCodebase(tree);
  assert.notEqual(await codebase(tree), await previous);
  const run = tree.run.bind(tree);
  tree.run = (args, options) => {
    assert.ok(!['status', 'diff', 'grep'].includes(args[0]));
    return run(args, options);
  };
  assert.equal(await branchKey(tree, undefined, 'salt'), graph.key);
  git(work, 'branch', '-f', 'main', 'HEAD');
  assert.equal(await branchKey(tree, undefined, 'salt'), undefined);
});
