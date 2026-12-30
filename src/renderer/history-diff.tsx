import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import type { Change, Diff, Hunk, Review } from '../shared';
import { diffSegments, findMatches, hunkRows, matchLimit } from '../search';
import type { FindOptions, FindResult } from '../search';
import { HighlightProvider } from './find';
import { sameDiff } from './refresh';
import { ReviewPane } from './review';
import type { ImageView, TextDiffMode } from './review';

interface Preview { diff?: Diff; error?: string }
interface Matches { first: number; result: FindResult }
interface Scan {
  files: Map<string, Matches>;
  paths: Set<string>;
  total: number;
  capped: boolean;
  skipped: number;
  done: number;
}

/** The text previews of a review, kept while its tab is in the background. Comparisons name commits, so they never go stale. */
export interface KeptPreviews { repo: string; comparison: string; files: Map<string, Preview> }

/** `changes` holds the files of `review` to search. Keep its identity while they are unchanged. */
export function useHistoryDiff(repo: string | undefined, review: Review | undefined, changes: Change[], options: FindOptions, header: FindResult, kept?: KeptPreviews) {
  // Share in-flight requests between the viewport and Find. Only mounted files retain previews.
  const source = useMemo(() => {
    if (!repo || !review) return;
    const pending = new Map<string, Promise<Preview>>();
    const visible = new Map<string, Preview>();
    const restored = kept?.repo === repo && kept.comparison === JSON.stringify(review.comparison) ? kept.files : undefined;
    // A review opened at a line reads that file again, because a kept preview may leave the line out.
    const preview = (path: string) => visible.get(path) ?? (path === review.focus?.path ? undefined : restored?.get(path));
    const tokens = new Map<string, string>();
    // A fast scroll can replace the viewport queue before earlier Git reads finish.
    const load = async (change: Change, canceled: () => boolean): Promise<Preview> => {
      while (pending.size >= 4 && !pending.has(change.path)) {
        await Promise.race(pending.values());
        if (canceled()) return {};
      }
      const cached = preview(change.path);
      if (cached) return cached;
      const existing = pending.get(change.path);
      if (existing) return existing;
      const token = crypto.randomUUID();
      tokens.set(change.path, token);
      const request = window.warden.diff(repo, change, review.comparison, token,
        change.path === review.focus?.path ? review.focus.line : undefined)
        .then(diff => ({ diff }), error => ({ error: String(error) }))
        .finally(() => { pending.delete(change.path); tokens.delete(change.path); });
      pending.set(change.path, request);
      return request;
    };
    return { repo, comparison: review.comparison, load, visible, preview, tokens, changes: review.changes, focus: review.focus };
  }, [repo, review]);

  useEffect(() => () => {
    source?.tokens.forEach(token => void window.warden.cancelRead(token));
  }, [source]);

  const search = useMemo(() => source && options.query && !header.error ? { source, changes, options, header } : undefined,
    [source, changes, options.query, options.regex, options.caseSensitive, header]);
  const [progress, setProgress] = useState<{ search: typeof search; scan: Scan }>();
  useEffect(() => {
    if (!search) { setProgress(undefined); return; }
    let canceled = false;
    const token = crypto.randomUUID();
    let filtering = false;
    async function run({ source, changes, options, header }: NonNullable<typeof search>) {
      const scan: Scan = { files: new Map(), paths: new Set(), total: header.total, capped: header.capped, skipped: 0, done: 0 };
      // Narrow large reviews in one streamed pass. The preview still decides which lines are searchable.
      let candidates = changes;
      if (candidates.length > 4) {
        filtering = true;
        try {
          const matches = await window.warden.searchChanges(source.repo, options, source.comparison, token);
          const paths = new Set(matches.map(item => item.path));
          candidates = candidates.filter(item => paths.has(item.path));
        } catch { /* A patch over the stream limit can still be searched file by file. */ }
        finally { filtering = false; }
        if (canceled) return;
        scan.done = changes.length - candidates.length;
      }
      // Process a bounded batch in file order so late results never renumber earlier matches.
      for (let i = 0; i < candidates.length; i += 2) {
        const batch = candidates.slice(i, i + 2);
        const previews = await Promise.all(batch.map(change => source.load(change, () => canceled)));
        if (canceled) return;
        previews.forEach(({ diff }, index) => {
          const path = batch[index].path;
          scan.done++;
          if (!diff || diff.before.kind === 'large' || diff.after.kind === 'large') scan.skipped++;
          if (diff?.kind !== 'text') return;
          const result = findMatches(diffSegments(diff.hunks), options, Math.max(1, matchLimit - scan.total));
          if (!result.total) return;
          scan.paths.add(path);
          if (scan.total === matchLimit) { scan.capped = true; return; }
          scan.files.set(path, { first: scan.total, result });
          scan.total += result.total;
          scan.capped ||= result.capped;
        });
        // Publish at widening intervals to avoid copying a growing match map after every pair.
        if (i && (i & (i - 1)) === 0) setProgress({ search, scan: { ...scan, files: new Map(scan.files), paths: new Set(scan.paths) } });
      }
      setProgress({ search, scan });
    }
    void run(search);
    return () => { canceled = true; if (filtering) void window.warden.cancelRead(token); };
  }, [search]);
  const scan = search && progress?.search === search ? progress.scan : undefined;
  const pending = !!search && (scan?.done ?? 0) < search.changes.length;
  return { source, scan, pending };
}

/** Only text is kept here. Images are kept with their view, and audio previews can be large. */
export function keepPreviews(source: Source | undefined): KeptPreviews | undefined {
  if (!source) return;
  const files = new Map<string, Preview>();
  for (const { path } of source.changes) {
    const preview = source.preview(path);
    if (preview?.diff?.kind === 'text') files.set(path, preview);
  }
  return { repo: source.repo, comparison: JSON.stringify(source.comparison), files };
}

type Source = NonNullable<ReturnType<typeof useHistoryDiff>['source']>;
export interface HistoryNavigation { jump: (path: string) => void }
export interface ReadingPosition { path: string; offset: number }
const estimate = 220;
/** The last pane height, so a review that opens again draws enough files in its first frame. */
let lastViewport = 600;
const noop = () => {};
const defaultView: ImageView = { wipe: 50 };

/** Extra controls for one hunk of a file in the review, such as agent actions. */
export type HistoryHunkActions = (change: Change, hunk: Hunk) => ReactNode;

const FileSection = memo(function FileSection({ change, preview, height, matches, active, line, textMode, setTextMode, view, hunkActions }: {
  line?: number; change: Change; preview?: Preview; height: number; matches?: Matches; active: number; hunkActions?: HistoryHunkActions;
  textMode: TextDiffMode; setTextMode: (value: TextDiffMode) => void; view: ImageView;
}) {
  const hunks = preview?.diff?.hunks;
  const target = useMemo((): [number, number] | undefined => {
    if (line === undefined || !hunks) return;
    for (const [index, hunk] of hunks.entries()) {
      const row = hunkRows(hunk).find(item => item.after === line);
      if (row) return [index, row.index];
    }
  }, [hunks, line]);
  return <section className="history-file" data-path={change.path} style={preview ? undefined : { height }}>
    <HighlightProvider value={{ result: matches?.result, active, target }}>
      <ReviewPane change={change} diff={preview?.diff} error={preview?.error} busy={false}
        textMode={textMode} setTextMode={setTextMode} imageView={view} onAction={noop}
        hunkActions={hunkActions && (hunk => hunkActions(change, hunk))} />
    </HighlightProvider>
  </section>;
});

export function HistoryDiff({ source, changes, position, select, navigation, textMode, setTextMode, scan, active, views, viewKey, onRendered, hunkActions }: {
  hunkActions?: HistoryHunkActions;
  source: Source; changes: Change[]; position: ReadingPosition; select: (path: string) => void;
  navigation: Ref<HistoryNavigation>; textMode: TextDiffMode; setTextMode: (value: TextDiffMode) => void;
  scan?: Scan; active: number; views: Map<string, ImageView>; viewKey: (path: string) => string; onRendered: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  // The scroll position last seen, and the layout it was measured against.
  const placed = useRef<{ y: number; changes: Change[]; offsets: number[] }>(undefined);
  const [version, resize] = useState(0);
  const [viewport, setViewport] = useState(lastViewport);
  const [loaded, redraw] = useState(0);
  const [anchor, setAnchor] = useState(() => ({ ...position }));
  const index = useMemo(() => Math.max(0, changes.findIndex(item => item.path === anchor.path)), [changes, anchor.path]);
  const offsets = useMemo(() => {
    const values = [0];
    for (const item of changes) values.push(values.at(-1)! + (heights.current.get(item.path) ?? estimate));
    return values;
  }, [changes, version]);
  const offset = changes[index].path === anchor.path ? anchor.offset : 0;
  const top = offsets[index] + Math.min(offset, offsets[index + 1] - offsets[index] - 1);
  let start = index, end = index + 1;
  while (start && offsets[start] > top - 350) start--;
  while (end < changes.length && offsets[end] < top + viewport + 350) end++;

  const anchorAt = (y: number, changes: Change[], offsets: number[]) => {
    let current = Math.min(index, changes.length - 1);
    while (current && offsets[current] > y + 0.5) current--;
    while (current + 1 < changes.length && offsets[current + 1] <= y + 0.5) current++;
    return { path: changes[current].path, offset: Math.max(0, y - offsets[current]) };
  };

  useImperativeHandle(navigation, () => ({ jump(path) {
    placed.current = undefined;
    setAnchor({ path, offset: 0 });
  }}), []);

  useLayoutEffect(() => {
    const node = container.current!;
    const observer = new ResizeObserver(() => {
      // Keep the last viewport height while Blast radius hides the diff.
      // A zero height removes the space needed to jump to the final file.
      if (!node.clientHeight) return;
      lastViewport = node.clientHeight;
      setViewport(lastViewport);
      resize(value => value + 1);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Restore the same file-relative offset after a placeholder above the viewport changes height.
  useLayoutEffect(() => {
    const node = container.current!;
    // A preview can finish after a scroll but before its event. Adopt that scroll instead of undoing it.
    // Content that shrank can also move the pane, but only to its new end.
    const last = placed.current;
    const y = node.scrollTop;
    if (last && last.changes === changes && Math.abs(y - last.y) > 1
      && (y > last.y || y < node.scrollHeight - node.clientHeight - 1)) {
      placed.current = { ...last, y };
      setAnchor(anchorAt(y, last.changes, last.offsets));
      return;
    }
    let changed = false;
    for (const section of node.querySelectorAll<HTMLElement>('.history-file')) {
      const path = section.dataset.path!;
      const height = section.getBoundingClientRect().height;
      if (height && height !== (heights.current.get(path) ?? estimate)) {
        heights.current.set(path, height);
        changed = true;
      }
    }
    if (changed) { resize(value => value + 1); return; }
    node.scrollTop = top;
    placed.current = { y: node.scrollTop, changes, offsets };
    position.path = changes[index].path;
    position.offset = offset;
    select(position.path);
    onRendered();
  }, [offsets, anchor, loaded, textMode, viewport]);

  useEffect(() => {
    let canceled = false;
    const queue = [...changes.slice(index, end), ...changes.slice(start, index).reverse()];
    const wanted = new Set(queue.map(item => item.path));
    for (const path of source.visible.keys()) if (!wanted.has(path)) source.visible.delete(path);
    async function worker() {
      while (!canceled && queue.length) {
        const item = queue.shift()!;
        if (source.visible.has(item.path)) continue;
        const preview = await source.load(item, () => canceled);
        if (canceled) return;
        const view = views.get(viewKey(item.path));
        const kept = view?.kept?.diff;
        source.visible.set(item.path, kept && preview.diff && sameDiff(kept, preview.diff) ? { diff: kept } : preview);
        if (view) view.kept = undefined;
        redraw(value => value + 1);
      }
    }
    void worker();
    void worker();
    return () => { canceled = true; };
  }, [source, changes, start, index, end]);

  return <div className="history-diffs" ref={container} onScroll={event => {
    const y = event.currentTarget.scrollTop;
    placed.current = { y, changes, offsets };
    const { path, offset } = anchorAt(y, changes, offsets);
    if (path !== anchor.path || Math.abs(offset - anchor.offset) > 0.5) setAnchor({ path, offset });
  }}>
    <div style={{ height: offsets[start] }} />
    {changes.slice(start, end).map(item => {
      const matches = scan?.files.get(item.path);
      const local = matches ? active - matches.first : -1;
      const key = viewKey(item.path);
      const kept = views.get(key)?.kept;
      const preview = source.preview(item.path) ?? (kept && { diff: kept.diff });
      if ((preview?.diff?.kind === 'image' || preview?.diff?.svg) && !views.has(key)) views.set(key, { ...defaultView });
      const view = views.get(key) ?? defaultView;
      return <FileSection key={item.path} change={item} preview={preview} height={heights.current.get(item.path) ?? estimate}
        matches={matches} active={matches && local >= 0 && local < matches.result.total ? local : -1}
        line={item.path === source.focus?.path ? source.focus.line : undefined}
        textMode={textMode} setTextMode={setTextMode} view={view} hunkActions={hunkActions} />;
    })}
    <div style={{ height: offsets.at(-1)! - offsets[end] + Math.max(0, viewport - (offsets.at(-1)! - offsets.at(-2)!)) }} />
  </div>;
}
