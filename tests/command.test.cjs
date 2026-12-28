const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { chmod, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { parseCommand, readLink, readRequest, requestArgument, requestLink } = require('../dist/command.cjs');

test('reads a folder and branch relative to the current folder', () => {
  const cwd = resolve('/work/atlas');
  const none = { branch: undefined, base: undefined, file: undefined, line: undefined, link: false };
  assert.deepEqual(parseCommand([], cwd), { ...none, path: cwd });
  assert.deepEqual(parseCommand(['../ridge', '--branch', 'feature/x'], cwd), { ...none, path: resolve('/work/ridge'), branch: 'feature/x' });
  assert.deepEqual(parseCommand(['-b', 'winter'], cwd), { ...none, path: cwd, branch: 'winter' });
  assert.equal(parseCommand(['--help'], cwd), undefined);
  const place = (...args) => { const { file, line } = parseCommand(args, cwd); return [file, line]; };
  assert.deepEqual(place('--file', 'src/a.ts:42'), ['src/a.ts', 42]);
  assert.deepEqual(place('-f', 'src/a.ts:42:7'), ['src/a.ts', 42]);
  assert.deepEqual(place('-f', 'src/a.ts', '-l', '9'), ['src/a.ts', 9]);
  assert.deepEqual(place('-f', 'odd:1', '-l', '9'), ['odd:1', 9], 'an explicit line keeps the name as it is');
  assert.deepEqual(place('-f', 'src/a.ts'), ['src/a.ts', undefined]);
  assert.equal(parseCommand(['--base', 'release'], cwd).base, 'release');
  assert.throws(() => parseCommand(['--line', '4'], cwd), /--file/);
  for (const line of ['0', 'x', '1.5']) assert.throws(() => parseCommand(['-f', 'a', '--line', line], cwd), /line number/);
  assert.throws(() => parseCommand(['one', 'two'], cwd), /one folder/);
  assert.throws(() => parseCommand(['--branch='], cwd), /branch name/);
  assert.throws(() => parseCommand(['--unknown'], cwd));
});

test('passes a request through the app arguments and ignores invalid ones', () => {
  const request = { path: resolve('/work/David & "Åsa" 100%'), branch: 'feature/ü', base: 'main', file: 'src/a b.ts', line: 3, reply: '/tmp/reply.sock' };
  assert.deepEqual(readRequest(['app', '--ozone-platform=headless', requestArgument(request)]), request);
  assert.equal(readRequest(['app', '/work']), undefined);
  assert.equal(readRequest(['--open-request=%7B']), undefined);
  assert.equal(readRequest([requestArgument({ ...request, path: 'relative' })]), undefined);
  assert.equal(readRequest([requestArgument({ ...request, branch: 3 })]), undefined);
  assert.equal(readRequest([requestArgument({ ...request, line: '3' })]), undefined);
});

test('round-trips links that are safe in Markdown and rejects malformed ones', () => {
  const request = { path: resolve('/work/David (and) Åsa'), branch: "fix/it's+100%", base: 'origin/main', file: 'src/[id]/a+b (c).ts', line: 42 };
  const link = requestLink(request);
  assert.match(link, /^git-warden:\/\/open\?[\w=&%.~-]+$/);
  assert.deepEqual(readLink(link), request);
  assert.deepEqual(readRequest(['app', '--flag', link]), request);
  const path = encodeURIComponent(request.path);
  assert.deepEqual(readLink('git-warden://open?path=' + path), { path: request.path, branch: undefined, base: undefined, file: undefined, line: undefined });
  for (const bad of ['git-warden://open', 'git-warden://open?path=relative', 'git-warden://run?path=' + path, 'https://open?path=' + path,
    `git-warden://open?path=${path}&line=4`, `git-warden://open?path=${path}&file=a&line=0`, 'git-warden://open?path=%2Fa%00', 'git-warden://open?path=%', 'nonsense']) {
    assert.equal(readLink(bad), undefined, bad);
  }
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
  const link = await run('-b', 'winter', '-f', 'src/a.ts:3', '--link');
  assert.match(link.stdout, /^git-warden:\/\/open\?path=.*warden-cli-\w+&branch=winter&file=src%2Fa\.ts&line=3\n$/);
  const help = await run('--help');
  assert.equal(help.code, 0);
  for (const text of ['--branch', '--file', '--line', '--base', '--link', '--help', 'Exit codes:', '100 seconds', 'Examples:']) assert.ok(help.stdout.includes(text), text);
  const missing = await run('nowhere');
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Folder not found/);
});
