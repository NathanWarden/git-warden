const { Git } = require('../dist/git.cjs');
const { execFileSync } = require('node:child_process');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');

async function benchmark() {
  const root = await mkdtemp(join(tmpdir(), 'warden-bench-'));
  const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty.config') };
  const git = (...args) => execFileSync('git', args, { cwd: root, env: { ...process.env, ...env }, stdio: 'pipe' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Benchmark');
    git('config', 'user.email', 'bench@example.test');
    for (const name of ['origin', 'secondary']) git('remote', 'add', name, '../' + name);
    const files = Array.from({ length: 100 }, (_, n) => join(root, n + '.txt'));
    for (const revision of ['before', 'after']) {
      await Promise.all(files.map((path, n) => writeFile(path, 'context\n'.repeat(100) + revision + ' ' + n + '\n')));
      git('add', '.');
      git('commit', '-qm', revision);
    }
    const tree = await new Git('git', env).open(root);
    const review = await tree.review('HEAD');
    const run = tree.run.bind(tree);
    let processes = 0;
    tree.run = (...args) => { processes++; return run(...args); };
    const rows = [];
    async function measure(operation, read) {
      const times = [];
      for (let n = 0; n < 5; n++) {
        processes = 0;
        const start = performance.now();
        await read();
        times.push(performance.now() - start);
      }
      rows.push({ operation, processes, medianMs: Math.round(times.sort((a, b) => a - b)[2]) });
    }
    await measure('Snapshot with two remotes', () => tree.snapshot());
    await measure('History', () => tree.history());
    await measure('Modified text file', () => tree.diff(review.changes[0], review.comparison));
    await measure('Search 100 files', async () => {
      const matches = await tree.searchChanges({ query: 'after 99', caseSensitive: true, regex: false }, review.comparison);
      assert.deepEqual(matches.map(item => item.path), ['99.txt']);
    });
    console.table(rows);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

benchmark().catch(error => { console.error(error); process.exitCode = 1; });
