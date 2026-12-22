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
  override set(key: string, value: T) {
    this.delete(key);
    if (this.size >= 512) this.delete(this.keys().next().value!);
    return super.set(key, value);
  }
}
