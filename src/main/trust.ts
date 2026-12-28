import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

async function gitMarker(path: string) {
  return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

/** Changes when the repository in this folder is replaced by another one. */
export async function repositoryIdentity(folder: string) {
  const marker = await gitMarker(join(folder, '.git'));
  if (!marker) return;
  const { dev, ino, birthtimeNs, ctimeNs } = marker;
  return [dev, ino, birthtimeNs, marker.isDirectory() ? 0n : ctimeNs].join(':');
}

/** Whether the user approved this repository or one that contains it. `path` must be a real path. */
export async function isTrusted(approved: Record<string, string>, path: string, identity: string) {
  if (approved[path] === identity) return true;
  for (let current = path; current !== dirname(current);) {
    current = dirname(current);
    // A containing repository only counts while it is still the one the user approved.
    if (approved[current] && approved[current] === await repositoryIdentity(current)) return true;
  }
  return false;
}

export async function findTrustedRepository(approved: Record<string, string>, folder: string) {
  // Check the nearest Git marker before running Git, including when a subfolder was selected.
  for (let current = folder; ; current = dirname(current)) {
    const identity = await repositoryIdentity(current);
    if (identity) return await isTrusted(approved, current, identity) ? { path: current, identity } : undefined;
    if (current === dirname(current)) return;
    if (await gitMarker(join(current, 'HEAD')) &&
      (await gitMarker(join(current, 'objects')) || await gitMarker(join(current, 'commondir')))) return;
  }
}
