const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { chmod, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { parseCommand, readRequest, requestArgument } = require('../dist/command.cjs');

test('reads a folder and branch relative to the current folder', () => {
  const cwd = resolve('/work/atlas');
  assert.deepEqual(parseCommand([], cwd), { path: cwd, branch: undefined });
  assert.deepEqual(parseCommand(['../ridge', '--branch', 'feature/x'], cwd), { path: resolve('/work/ridge'), branch: 'feature/x' });
  assert.deepEqual(parseCommand(['-b', 'winter'], cwd), { path: cwd, branch: 'winter' });
  assert.equal(parseCommand(['--help'], cwd), undefined);
  assert.throws(() => parseCommand(['one', 'two'], cwd), /one folder/);
  assert.throws(() => parseCommand(['--branch='], cwd), /branch name/);
  assert.throws(() => parseCommand(['--unknown'], cwd));
});

test('passes a request through the app arguments and ignores invalid ones', () => {
  const request = { path: resolve('/work/David & "Åsa" 100%'), branch: 'feature/ü', reply: '/tmp/reply.sock' };
  assert.deepEqual(readRequest(['app', '--ozone-platform=headless', requestArgument(request)]), request);
  assert.equal(readRequest(['app', '/work']), undefined);
  assert.equal(readRequest(['--open-request=%7B']), undefined);
  assert.equal(readRequest([requestArgument({ ...request, path: 'relative' })]), undefined);
  assert.equal(readRequest([requestArgument({ ...request, branch: 3 })]), undefined);
});

// A stand-in for macOS's open command answers as the app would.
test('reports the outcome with its exit code', { skip: process.platform !== 'darwin' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'warden-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'open'), `#!${process.execPath}
    const { readRequest, sendReply } = require(${JSON.stringify(resolve('dist/command.cjs'))});
    const request = readRequest(process.argv);
    if (request.branch === 'crash') process.exit(1);
    sendReply(request, request.branch === 'bad' ? { error: 'No such branch.' } : { path: request.path + (process.env.CLAUDECODE ?? '') });
  `);
  await chmod(join(root, 'open'), 0o755);
  const run = (...args) => new Promise(done => execFile(process.execPath, [resolve('dist/cli.cjs'), ...args],
    { cwd: root, env: { ...process.env, PATH: root + ':' + process.env.PATH, CLAUDECODE: '1' } },
    (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr })));
  const good = await run('.', '-b', 'winter');
  assert.equal(good.code, 0, good.stderr);
  assert.match(good.stdout, /^Opened winter in .*warden-cli-\w+\n$/);
  assert.deepEqual(await run('-b', 'bad'), { code: 1, stdout: '', stderr: 'No such branch.\n' });
  assert.deepEqual(await run('-b', 'crash'), { code: 1, stdout: '', stderr: 'Git Warden could not start.\n' });
  const help = await run('--help');
  assert.equal(help.code, 0);
  for (const text of ['--branch', '--help', 'Exit codes:', '100 seconds', 'Examples:']) assert.ok(help.stdout.includes(text), text);
  const missing = await run('nowhere');
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Folder not found/);
});
