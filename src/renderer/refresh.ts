import type { Conflict, Diff, Version } from '../shared';

/** Collapse a burst into one read plus a trailing read for changes arriving during it. */
export function coordinateRefresh(load: (id: string) => Promise<void>) {
  const jobs = new Map<string, { dirty: boolean; done: Promise<void> }>();
  return (id: string) => {
    const running = jobs.get(id);
    if (running) {
      running.dirty = true;
      return running.done;
    }
    const job = { dirty: false, done: Promise.resolve() };
    jobs.set(id, job);
    job.done = Promise.resolve().then(async () => {
      try {
        do {
          job.dirty = false;
          await load(id);
        } while (job.dirty);
      } finally { jobs.delete(id); }
    });
    return job.done;
  };
}

/** Keep recent reading positions without retaining every file visited during a session. */
export class RecentViews<T> extends Map<string, T> {
  constructor(private readonly limit = 512) { super(); }
  override set(key: string, value: T) {
    this.delete(key);
    if (this.size >= this.limit) this.delete(this.keys().next().value!);
    return super.set(key, value);
  }
}

function sameVersion(previous: Version, next: Version) {
  return previous.kind === next.kind && previous.size === next.size && previous.hash === next.hash && previous.text === next.text &&
    (previous.kind !== 'audio' || next.kind !== 'audio' || previous.mime === next.mime);
}

export function sameConflict(previous: Conflict, next: Conflict) {
  return (['base', 'current', 'incoming', 'result'] as const).every(key => sameVersion(previous[key], next[key]));
}

/** Whether a refreshed diff shows the same thing, so its preview, playback and scroll position can be kept. */
export function sameDiff(previous: Diff, next: Diff) {
  return previous.kind === next.kind && previous.note === next.note && previous.token === next.token &&
    sameVersion(previous.before, next.before) && sameVersion(previous.after, next.after) &&
    JSON.stringify(previous.hunks) === JSON.stringify(next.hunks);
}
