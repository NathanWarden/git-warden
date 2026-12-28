import type { Hunk } from '../shared';

export const patchArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-indent-heuristic',
  '--src-prefix=a/', '--dst-prefix=b/', '--find-renames', '--unified=3', '--inter-hunk-context=0', '--patch'];

/** Decodes a path that Git quoted C-style because it holds special or non-ASCII characters. */
export function unquotePath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) return value;
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  for (let index = 1; index < value.length - 1; index++) {
    const character = value[index];
    if (character !== '\\') { bytes.push(...Buffer.from(character)); continue; }
    const next = value[++index];
    if (/[0-7]/.test(next)) { bytes.push(parseInt(value.slice(index, index + 3), 8)); index += 2; }
    else bytes.push(escapes[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}

export function patchPath(value: string, prefix: string): string | undefined {
  const path = unquotePath(value.replace(/\t$/, ''));
  if (path === '/dev/null') return undefined;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** Splits a multi-file patch into the hunks of each file, keyed by its new path (old path for deletions). */
export function patchFiles(patch: string): { path: string; hunks: Hunk[] }[] {
  const files: { from?: string; to?: string; hunks: Hunk[] }[] = [];
  for (const value of patch.replace(/\n$/, '').split('\n')) {
    if (/^diff --(?:git|cc|combined) /.test(value)) { files.push({ hunks: [] }); continue; }
    const current = files.at(-1);
    if (!current) continue;
    if (!current.hunks.length && value.startsWith('--- ')) current.from = patchPath(value.slice(4), 'a/');
    else if (!current.hunks.length && value.startsWith('+++ ')) current.to = patchPath(value.slice(4), 'b/');
    else if (value.startsWith('@@')) current.hunks.push({ header: value, lines: [] });
    else current.hunks.at(-1)?.lines.push(value);
  }
  return files.flatMap(({ from, to, hunks }) => {
    const path = to ?? from;
    return path !== undefined && hunks.length ? [{ path, hunks }] : [];
  });
}

/**
 * Adds a hunk of unchanged lines around `line` of the new version, unless a hunk already shows it. The added hunk stops
 * at its neighbors, so no line is shown twice.
 */
export function showLine(hunks: Hunk[], text: string, line: number, radius = 10): Hunk[] {
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  if (line < 1 || line > lines.length) return hunks;
  let index = 0, first = 1, shift = 0, last = lines.length;
  for (; index < hunks.length; index++) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(hunks[index].header);
    if (!match) return hunks;
    const [oldCount, count] = [Number(match[2] ?? 1), Number(match[4] ?? 1)];
    // Git names the line before an empty range.
    const oldStart = Number(match[1]) + (oldCount ? 0 : 1), start = Number(match[3]) + (count ? 0 : 1);
    if (line < start) { last = start - 1; break; }
    if (line < start + count) return hunks;
    first = start + count;
    shift = oldStart + oldCount - first;
  }
  const from = Math.max(first, line - radius), to = Math.min(last, line + radius);
  const size = to - from + 1;
  const hunk = { header: `@@ -${from + shift},${size} +${from},${size} @@ Unchanged lines`, lines: lines.slice(from - 1, to).map(value => ' ' + value) };
  return [...hunks.slice(0, index), hunk, ...hunks.slice(index)];
}

export function splitPatch(patch: string): { prefix: string; hunks: Hunk[] } {
  const lines = patch.replace(/\n$/, '').split('\n');
  const first = lines.findIndex(value => value.startsWith('@@ '));
  if (first < 0) return { prefix: patch, hunks: [] };
  const hunks: Hunk[] = [];
  for (const value of lines.slice(first)) {
    if (value.startsWith('@@ ')) hunks.push({ header: value, lines: [] });
    else hunks.at(-1)?.lines.push(value);
  }
  return { prefix: lines.slice(0, first).join('\n') + '\n', hunks };
}
