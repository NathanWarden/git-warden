import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseCommand, requestArgument, requestLink, usage, waitSeconds } from './command';
import type { OpenReply, OpenRequest } from './command';

/** Starts the app. If it is already running, the new process hands over the request and exits. */
function launch(request: OpenRequest & { reply: string }, fail: (message: string) => void) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    // Git Warden runs agents itself, and Claude Code refuses to start when it seems to be inside another session.
    if (key === 'ELECTRON_RUN_AS_NODE' || key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_')) delete env[key];
  }
  const argument = requestArgument(request);
  const mac = process.platform === 'darwin';
  const child = mac
    ? spawn('open', ['-n', '-a', resolve(process.execPath, '../../..'), '--args', argument], { env, stdio: 'ignore' })
    : spawn(process.execPath, [argument], { env, stdio: 'ignore', detached: true });
  child.once('error', error => fail('Git Warden could not start. ' + error.message));
  if (mac) child.once('exit', code => { if (code) fail('Git Warden could not start.'); });
  child.unref();
}

function main() {
  const command = parseCommand(process.argv.slice(2), process.cwd());
  if (!command) { console.log(usage); return; }
  if (!statSync(command.path, { throwIfNoEntry: false })?.isDirectory()) throw new Error('Folder not found: ' + command.path);
  const { link, ...request } = command;
  if (link) { console.log(requestLink(request)); return; }
  const folder = mkdtempSync(join(tmpdir(), 'warden-'));
  const reply = process.platform === 'win32' ? '\\\\.\\pipe\\warden-' + randomUUID() : join(folder, 'reply.sock');
  function finish(code: number, message: string) {
    rmSync(folder, { recursive: true, force: true });
    (code ? process.stderr : process.stdout).write(message + '\n', () => process.exit(code));
  }
  const server = createServer(socket => {
    let packet = '';
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.on('data', data => { packet += data; });
    socket.on('end', () => {
      try {
        const result = JSON.parse(packet) as OpenReply;
        if ('error' in result) finish(1, result.error);
        else finish(0, 'Opened ' + [command!.file && command!.file + (command!.line ? ':' + command!.line : ''), command!.branch, result.path].filter(Boolean).join(' in '));
      } catch { finish(1, 'Git Warden sent an unreadable reply.'); }
    });
  });
  server.once('error', error => finish(1, error.message));
  server.listen(reply, () => launch({ ...request, reply }, message => finish(1, message)));
  setTimeout(() => finish(2, 'Git Warden has not opened this yet. It may be waiting for you to approve the repository or close a dialog.'), waitSeconds * 1000);
}

try { main(); }
catch (error) {
  console.error((error as Error).message + '\nRun git-warden --help for usage.');
  process.exitCode = 1;
}
