import type { Change, Commit, Comparison, HistorySearch } from '../shared';
import type { Worktree } from './git';
import { GitError } from './git-process';

export type BlobPair = { before: string; after: string; oldMode: string; mode: string };
export interface ReviewIndex { comparison: Comparison; entries: Map<string, BlobPair> }

export function parseChanges(data: Buffer, entries: Map<string, BlobPair>): Change[] {
  const fields = data.toString('utf8').split('\0').filter(Boolean);
  const changes: Change[] = [];
  for (let index = 0; index < fields.length;) {
    const [oldMode, mode, before, after, status] = fields[index++].slice(1).split(' ');
    const first = fields[index++];
    const renamed = /^[RC]/.test(status);
    const path = renamed ? fields[index++] : first;
    entries.set(JSON.stringify([first, path]), { oldMode, mode, before, after });
    changes.push({ status, path, oldPath: renamed ? first : undefined, area: 'history' });
  }
  return changes;
}

export async function loadHistory(tree: Worktree, path?: string, limit = 150, search?: HistorySearch): Promise<Commit[]> {
  const args = ['log', '--topo-order', '-z', '--format=%H%x00%P%x00%an%x00%aI%x00%D%x00%s',
    '-n', String(Math.max(1, Math.min(1000, Math.trunc(limit) || 150)))];
  const query = search?.query.trim();
  if (search && query) {
    if (query.includes('\0') || query.includes('\n')) throw new Error('Search text cannot contain line breaks.');
    // Plain text, ignoring case. -S finds commits that change how often the text occurs, so it was added or removed.
    if (search.kind === 'message') args.push('--regexp-ignore-case', '--fixed-strings', '--grep=' + query);
    else if (search.kind === 'author') args.push('--regexp-ignore-case', '--fixed-strings', '--author=' + query);
    else if (search.kind === 'changes') args.push('--regexp-ignore-case', '-S' + query);
    else throw new Error('Unknown history search.');
  }
  if (path) args.push('--follow');
  args.push('HEAD', '--');
  if (path) args.push(path);
  const log = await tree.run(args).catch(async error => {
    if (error instanceof GitError && error.code === 128 &&
        !(await tree.run(['rev-parse', '--verify', '--quiet', 'HEAD'], { allowed: [1] })).length) return Buffer.alloc(0);
    throw error;
  });
  const records = log.toString('utf8').split('\0');
  const commits: Commit[] = [];
  let lanes: string[] = [];
  for (let index = 0; index + 5 < records.length; index += 6) {
    const [id, parentsRaw, author, date, refs, subject] = records.slice(index, index + 6);
    const parents = parentsRaw.split(' ').filter(Boolean);
    if (!lanes.includes(id)) lanes.push(id);
    const lane = lanes.indexOf(id);
    const from = [...lanes];
    lanes.splice(lane, 1, ...parents.filter(parent => !lanes.includes(parent)));
    commits.push({ id, parents, author, date, refs, subject, lane, from, to: [...lanes] });
  }
  return commits;
}
