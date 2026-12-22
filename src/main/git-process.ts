import { spawn } from 'node:child_process';

export const previewLimit = 24 * 1024 * 1024;

export class GitError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

export function redact(value: string): string {
  return value.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1[credentials]@')
    .replace(/([?&](?:token|access_token|password|key|secret)=)[^&#\s]+/gi, '$1[redacted]');
}

export interface RunOptions {
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  input?: string | Buffer;
  allowed?: number[];
  limit?: number;
  progress?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
}

export class GitProcess {
  constructor(readonly executable = 'git', readonly environment: NodeJS.ProcessEnv = {}) {}

  run(cwd: string, args: string[], options: RunOptions = {}): Promise<Buffer> {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|CONFIG_COUNT|CONFIG_KEY_|CONFIG_VALUE_)/.test(key)) delete env[key];
    }
    return new Promise((accept, reject) => {
      options.signal?.throwIfAborted();
      const child = spawn(this.executable, ['--no-pager', ...args], {
        cwd, env: { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...this.environment, ...options.env },
        signal: options.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const chunks: Buffer[] = [];
      let size = 0, stderr = '', bounded = false;
      child.on('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT'
        ? new Error('Git could not start. Choose an installed Git executable in Settings.') : error));
      let partial = '';
      if (options.onLine) child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: Buffer | string) => {
        if (typeof chunk === 'string') {
          size += Buffer.byteLength(chunk);
          if (size > (options.limit ?? previewLimit)) {
            if (!bounded) { bounded = true; child.kill(); }
            return;
          }
          const lines = chunk.split('\n');
          lines[0] = partial + lines[0];
          partial = lines.pop()!;
          for (const value of lines) options.onLine!(value);
          return;
        }
        size += chunk.length;
        if (size <= (options.limit ?? previewLimit)) chunks.push(chunk);
        else if (!bounded) { bounded = true; child.kill(); }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        const output = redact(chunk.toString());
        stderr = (stderr + output).slice(-16_384);
        if (options.progress) {
          const last = output.split(/[\r\n]/).filter(Boolean).at(-1);
          if (last) options.progress(last);
        }
      });
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') reject(error);
      });
      child.stdin.end(options.input);
      child.on('close', code => {
        if (partial && !bounded) options.onLine?.(partial);
        if (bounded) reject(new Error('Git output is too large to preview.'));
        else if (code !== null && (code === 0 || options.allowed?.includes(code))) accept(Buffer.concat(chunks));
        else {
          const stdout = options.progress ? redact(Buffer.concat(chunks).toString().slice(-16_384)).trim() : '';
          reject(new GitError(code ?? -1, [stdout, stderr.trim()].filter(Boolean).join('\n') ||
            'Git stopped before completing the operation.'));
        }
      });
    });
  }
}
