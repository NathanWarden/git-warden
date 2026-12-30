import { createContext, useContext, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronsLeftRight, File, FileAudio, FileCode2, FileImage, FileWarning, Minus, Plus, Scan, ZoomIn, ZoomOut } from 'lucide-react';
import { audioMime } from '../shared';
import type { Action, AudioVersion, Change, Conflict, Diff, Hunk, Operation, Version } from '../shared';
import type { ImageInfo, PixelDiffMode, PreviewReply, PreviewRequest } from './image-worker';
import { checkSize, previewRegion } from './image-geometry';
import { iconChoices } from './icons';
import { Marked, useActiveHunk, useActiveRow, useTargetRow } from './find';
import { Windowed, WindowedHunks } from './windowed';
import { conflictId, headerId, hunkRows, rowId, textSize } from '../search';
import type { TextRow, TextSize } from '../search';

export function filename(path: string) { return path.split('/').at(-1) ?? path; }
export function FileIcon({ path, size = 15 }: { path: string; size?: number }) {
  if (/\.(png|jpe?g|webp|gif|bmp|svg|ico|icns|cur|avif)$/i.test(path)) return <FileImage size={size} />;
  if (audioMime(path)) return <FileAudio size={size} />;
  if (/\.(tsx?|jsx?|py|go|rs|sh|css|html|json|yaml|toml|md)$/i.test(path)) return <FileCode2 size={size} />;
  return <File size={size} />;
}
export function Empty({ title, detail }: { title: string; detail?: string }) {
  // A title that ends in an ellipsis reports progress. style.css delays it, so quick loads do not flash a message.
  return <div className={title.endsWith('…') ? 'empty loading' : 'empty'}><span className="empty-icon"><FileCode2 size={24} /></span><h2>{title}</h2>{detail && <p>{detail}</p>}</div>;
}

type Pair = [TextRow | undefined, TextRow | undefined];
function pairs(values: TextRow[]) {
  const paired: Pair[] = [];
  for (let index = 0; index < values.length;) {
    const row = values[index++];
    if (row.side === 'context' || row.side === 'note') paired.push([row, row]);
    else {
      const left: TextRow[] = [], right: TextRow[] = [];
      index--;
      while (values[index]?.side === 'removed') left.push(values[index++]);
      while (values[index]?.side === 'added') right.push(values[index++]);
      for (let offset = 0; offset < Math.max(left.length, right.length); offset++) paired.push([left[offset], right[offset]]);
    }
  }
  return paired;
}

function marker(row?: TextRow) {
  return row?.side === 'added' ? '+' : row?.side === 'removed' ? '−' : ' ';
}

/**
 * Reserves the width of the longest line, so a table keeps its width while only some of its rows are drawn.
 * `numbers` is how many line number columns the table has.
 */
function CodeSize({ size, numbers = 1 }: { size: TextSize; numbers?: number }) {
  return <thead className="code-size" aria-hidden="true"><tr>
    {Array.from({ length: numbers }, (_, index) => <td className="line-number" key={index}><i style={{ width: size.digits + 'ch' }} /></td>)}
    <td className="marker" />
    {/* The padding of a code cell, plus a pixel for rounding. */}
    <td><i style={{ width: `calc(${size.columns}ch + 9px)` }} /></td>
  </tr></thead>;
}

export type TextDiffMode = 'unified' | 'split' | 'wipe';
const textModeKey = 'textDiffMode';

/** The last text diff mode, shared across repositories and kept after a restart. */
export function useTextMode(): [TextDiffMode, (mode: TextDiffMode) => void] {
  const [mode, setMode] = useState<TextDiffMode>(() => {
    try {
      const saved = localStorage.getItem(textModeKey);
      if (saved === 'unified' || saved === 'split') return saved;
    } catch { /* Storage may be unavailable. */ }
    return 'wipe';
  });
  function changeMode(next: TextDiffMode) {
    setMode(next);
    try { localStorage.setItem(textModeKey, next); }
    catch { /* Keep the selection for this session. */ }
  }
  return [mode, changeMode];
}

// Keep the offset even when windowing replaces every visible hunk.
function wipeScroll() {
  const panes = new Set<HTMLDivElement>();
  let left = 0;
  function position(pane: HTMLDivElement) {
    if (pane.scrollLeft !== left) pane.scrollLeft = left;
    pane.style.setProperty('--wipe-scroll', left + 'px');
  }
  return {
    attach(pane: HTMLDivElement) {
      panes.add(pane);
      position(pane);
      return () => { panes.delete(pane); };
    },
    sync(pane: HTMLDivElement) {
      if (left === pane.scrollLeft) return;
      left = pane.scrollLeft;
      panes.forEach(position);
    },
  };
}

function WipeCode({ index, rows, size, wipe, setWipe, scroll }: {
  index: number; rows: Pair[]; size: TextSize; wipe: number; setWipe: (value: number) => void;
  scroll: ReturnType<typeof wipeScroll>;
}) {
  const active = useActiveRow(index);
  const target = useTargetRow(index);
  const current = active >= 0 ? rows.findIndex(pair => pair.some(row => row?.index === active)) : -1;
  const pane = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const velocity = useRef(0);
  useLayoutEffect(() => {
    const node = pane.current!;
    const overlay = track.current!;
    const detach = scroll.attach(node);
    // The content box ends above the native scrollbar, including after a resize.
    const observer = new ResizeObserver(([entry]) => {
      overlay.style.height = entry.contentRect.height + 'px';
    });
    observer.observe(node);
    return () => { observer.disconnect(); detach(); };
  }, [scroll]);
  function stop() {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  }
  useLayoutEffect(() => stop, [scroll]);
  function move(event: React.PointerEvent) {
    const rect = track.current!.getBoundingClientRect();
    const node = pane.current!;
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    setWipe(100 * x / rect.width);
    // Ramp up to one pixel per millisecond. Moving the pointer updates the
    // running animation without restarting its clock on every pointer event.
    const edge = Math.min(72, rect.width / 4);
    velocity.current = (Math.max(0, x - rect.width + edge) - Math.max(0, edge - x)) / edge;
    if (!velocity.current) return stop();
    if (frame.current) return;
    let start = performance.now();
    let target = node.scrollLeft;
    function tick(now: number) {
      target += velocity.current * Math.min(50, Math.max(0, now - start));
      start = now;
      node.scrollLeft = target;
      scroll.sync(node);
      // The first frame can share the pointer event's timestamp. At either
      // boundary keep going if we're moving away from it, even with zero elapsed time.
      const canScroll = velocity.current > 0 ? target < node.scrollWidth - node.clientWidth : target > 0;
      frame.current = canScroll ? requestAnimationFrame(tick) : 0;
    }
    frame.current = requestAnimationFrame(tick);
  }
  const split = `calc(var(--wipe-scroll) + var(--visible) * ${wipe / 100})`;
  return <div className="wipe-view">
    <div className="code-scroll" ref={pane} onScroll={event => scroll.sync(event.currentTarget)}>
      <div className="wipe-code">
        {(['before', 'after'] as const).map((layer, side) => <table key={layer} aria-label={side ? 'After text' : 'Before text'}
          className={'wipe-layer wipe-' + layer} style={{ clipPath: side ? `inset(0 0 0 ${split})` : `inset(0 calc(100% - ${split}) 0 0)` }}>
          <CodeSize size={size} /><Windowed table rows={rows} active={current}>{(pair, row) => {
            const item = pair[side];
            return <tr className={item?.side ?? 'gap'} key={row} data-target={pair[1]?.index === target || undefined}>
              <td className="line-number">{side ? item?.after : item?.before}</td>
              <td className="marker">{marker(item)}</td>
              <td><code>{item ? <Marked id={rowId(index, item.index)} text={item.text} /> : ' '}</code></td>
            </tr>;
          }}</Windowed>
        </table>)}
      </div>
    </div>
    <div className="wipe-track" ref={track}>
      <input className="text-wipe-control" type="range" min={0} max={100} step="any" value={wipe}
        aria-label="Before and after text wipe" aria-valuetext={`${Math.round(wipe)}% before, ${100 - Math.round(wipe)}% after`}
        onChange={event => setWipe(event.target.valueAsNumber)} />
      <span className="wipe-divider text-wipe-divider" style={{ left: wipe + '%' }} aria-hidden="true"
        onPointerDown={event => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); move(event); } }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event); }}
        onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}>
        <span className="wipe-handle"><ChevronsLeftRight size={16} /></span>
      </span>
    </div>
  </div>;
}

function SplitCode({ index, rows }: { index: number; rows: Pair[] }) {
  const sizes = useMemo(() => [0, 1].map(side => textSize(rows.flatMap(pair => pair[side] ?? []))), [rows]);
  const active = useActiveRow(index);
  const target = useTargetRow(index);
  const current = active >= 0 ? rows.findIndex(pair => pair.some(row => row?.index === active)) : -1;
  const panes = useRef<(HTMLDivElement | null)[]>([]);
  // Keep both versions at the same horizontal position so aligned rows stay comparable.
  function sync(event: React.UIEvent<HTMLDivElement>) {
    const { scrollLeft } = event.currentTarget;
    panes.current.forEach(pane => {
      if (pane && pane !== event.currentTarget && pane.scrollLeft !== scrollLeft) pane.scrollLeft = scrollLeft;
    });
  }
  return <div className="split-panes">{(['Before', 'After'] as const).map((title, side) =>
    <div className="split-pane" key={title} ref={node => { panes.current[side] = node; }} onScroll={sync}>
      <table aria-label={title + ' text'} className="split-code"><CodeSize size={sizes[side]} /><Windowed table rows={rows} active={current}>{(pair, row) => {
        const item = pair[side];
        return <tr className={item?.side ?? 'gap'} key={row} data-target={pair[1]?.index === target || undefined}>
          <td className="line-number">{side ? item?.after : item?.before}</td>
          <td className="marker">{marker(item)}</td>
          <td><code>{item ? <Marked id={rowId(index, item.index)} text={item.text} /> : ' '}</code></td>
        </tr>;
      }}</Windowed></table>
    </div>)}</div>;
}

function UnifiedCode({ index, values }: { index: number; values: TextRow[] }) {
  const size = useMemo(() => textSize(values), [values]);
  const target = useTargetRow(index);
  return <table aria-label="Unified diff" className="unified-code"><CodeSize size={size} numbers={2} />
    <Windowed table rows={values} active={useActiveRow(index)}>{row =>
      <tr className={row.side} key={row.index} data-target={row.index === target || undefined}>
        <td className="line-number">{row.before}</td><td className="line-number">{row.after}</td>
        <td className="marker">{marker(row)}</td><td><code><Marked id={rowId(index, row.index)} text={row.text} /></code></td>
      </tr>}
    </Windowed>
  </table>;
}

/** Extra controls for one hunk, such as agent actions. */
export type HunkActions = (hunk: Hunk, index: number) => ReactNode;

function TextDiff({ diff, mode, change, action, busy, hunkActions }: {
  diff: Diff; mode: TextDiffMode; change: Change; action: (value: Action) => void; busy: boolean; hunkActions?: HunkActions;
}) {
  // Start at the left edge to show all of the after text. A deleted file has none, so show its before text instead.
  const start = diff.after.kind === 'missing' ? 100 : 0;
  const scroll = useMemo(wipeScroll, [change.path, start]);
  const active = useActiveHunk();
  const activeRow = useActiveRow(active);
  const rows = useMemo(() => diff.hunks.map(hunkRows), [diff.hunks]);
  const match = active + ':' + activeRow;
  const [state, setState] = useState<{ start: number; wipe: number; match?: string }>({ start, wipe: start });
  const placed = state.start === start ? state.wipe : start;
  // Uncover a match that the wipe hides completely, until the divider is moved or the match changes.
  const side = state.start === start && state.match === match ? undefined : rows[active]?.[activeRow]?.side;
  const wipe = side === 'removed' && placed === 0 ? 100 : side === 'added' && placed === 100 ? 0 : placed;
  const setWipe = (value: number) => setState({ start, wipe: value, match });
  const paired = useMemo(() => mode === 'unified' ? undefined : rows.map(pairs), [rows, mode]);
  const counts = useMemo(() => (paired ?? rows).map(hunk => hunk.length), [paired, rows]);
  // Give every hunk the width of the file's longest line, so the shared wipe sits at the same column in each.
  const size = useMemo(() => mode === 'wipe' ? textSize(rows.flat()) : undefined, [rows, mode]);
  return diff.hunks.length ? <div className="text-diff"><WindowedHunks rows={counts} active={active}>{index => {
    const hunk = diff.hunks[index];
    return <section className="hunk" aria-label={'Hunk ' + (index + 1)}>
      <div className="hunk-header"><code><Marked id={headerId(index)} text={hunk.header} /></code><span className="hunk-actions">
        {hunkActions?.(hunk, index)}{diff.token &&
        <button className="small" disabled={busy} onClick={() => action({
          name: change.area === 'staged' ? 'unstageHunk' : 'stageHunk', change, token: diff.token, hunk: index,
        })}>{change.area === 'staged' ? 'Unstage hunk' : 'Stage hunk'}</button>}</span></div>
      {paired && size ? <WipeCode index={index} rows={paired[index]} size={size} wipe={wipe} setWipe={setWipe} scroll={scroll} />
        : <div className="code-scroll">{paired ? <SplitCode index={index} rows={paired[index]} />
          : <UnifiedCode index={index} values={rows[index]} />}</div>}
    </section>;
  }}</WindowedHunks></div> : <Empty title="No text hunks" detail="This change may affect a filename, file mode, or empty file." />;
}

type ImageDiffMode = PixelDiffMode | 'wipe';
const imageModeKey = 'imageDiffMode';
const ImageMode = createContext<[ImageDiffMode, (mode: ImageDiffMode) => void] | null>(null);

function readImageMode(): ImageDiffMode {
  try {
    const saved = localStorage.getItem(imageModeKey);
    if (saved === 'exact' || saved === 'magnitude' || saved === 'inversion') return saved;
  } catch { /* Storage may be unavailable. */ }
  return 'wipe';
}

export function ImageModeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState(readImageMode);
  function changeMode(next: ImageDiffMode) {
    setMode(next);
    try { localStorage.setItem(imageModeKey, next); }
    catch { /* Keep the selection for this session. */ }
  }
  return <ImageMode.Provider value={[mode, changeMode]}>{children}</ImageMode.Provider>;
}

export interface ImageView {
  zoom?: number; wipe: number; left?: number; top?: number;
  /** What the comparison last drew. A tab or worktree that is shown again paints it while the images are decoded. */
  kept?: KeptImage;
  /** Fills `kept`. Set while the comparison is on screen. */
  keep?: () => void;
}
interface KeptImage {
  diff: Diff; size?: string; result: ImageInfo; rendered: PreviewRequest; fit: number;
  frames: (OffscreenCanvas | undefined)[]; bytes: number; time: number;
}
const keptImageLimit = 128 * 1024 * 1024;

/** Keeps the comparisons on screen before their tab or worktree is left, dropping the oldest ones over the memory limit. */
export function keepImages(views: Map<string, ImageView>) {
  for (const view of views.values()) view.keep?.();
  let bytes = 0;
  for (const view of [...views.values()].filter(view => view.kept).sort((a, b) => b.kept!.time - a.kept!.time)) {
    bytes += view.kept!.bytes;
    if (bytes > keptImageLimit) view.kept = undefined;
  }
}

// Keep repository markup out of the live document. Strip external image elements
// so a blocked resource cannot paint a broken-image placeholder over the artwork.
async function svgBitmap(text?: string) {
  if (text === undefined) return;
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg' || doc.querySelector('parsererror')) {
    throw new Error('Invalid SVG document.');
  }
  for (const element of doc.querySelectorAll('*')) {
    if (['script', 'animate', 'animateTransform', 'animateMotion', 'set', 'discard'].includes(element.localName)) {
      element.remove();
    } else if (['image', 'feImage', 'use'].includes(element.localName)) {
      const href = element.getAttribute('href') ?? element.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (href && !/^(#|data:image\/)/i.test(href.trim())) element.remove();
    }
  }
  const svg = new XMLSerializer().serializeToString(root);
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    checkSize(width, height);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
    return canvas.transferToImageBitmap();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Lays a canvas over the part of the image that it draws. */
function place(canvas: HTMLCanvasElement, { x, y, width, height, fullWidth, fullHeight }: PreviewRequest['region']) {
  Object.assign(canvas.style, { left: x / fullWidth * 100 + '%', top: y / fullHeight * 100 + '%',
    width: width / fullWidth * 100 + '%', height: height / fullHeight * 100 + '%' });
}

type IconChoice = ReturnType<typeof iconChoices>['initial'];
function ImageDiff({ diff, view, icon, fallback }: {
  diff: Diff; view: ImageView; icon?: IconChoice; fallback: (error: string) => void;
}) {
  // Only the first render and its effects use the kept picture.
  const restored = useRef(view.kept?.diff === diff && view.kept.size === icon?.size ? view.kept : undefined);
  const kept = restored.current;
  const [result, setResult] = useState(kept?.result);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(view.zoom);
  const [fit, setFit] = useState(kept?.fit ?? 1);
  const [mode, changeMode] = useContext(ImageMode)!;
  const [wipe, setWipe] = useState(view.wipe);
  const [rendered, setRendered] = useState(kept?.rendered);
  const scale = Math.max(0.001, zoom ?? fit);
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const viewports = useRef<(HTMLDivElement | null)[]>([]);
  const early = useRef<PreviewRequest>(undefined);
  const request = useRef<(value: PreviewRequest) => void>(value => { early.current = value; });
  const drag = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined);

  useEffect(() => {
    const worker = new Worker(new URL('./image-worker.js', import.meta.url), { type: 'module' });
    // The kept picture stays up until this worker has decoded the same images and draws over it.
    const waiting = Boolean(restored.current);
    restored.current = undefined;
    if (!waiting) { setResult(undefined); setRendered(undefined); }
    setError('');
    let busy = waiting;
    let queued = waiting ? early.current : undefined;
    let previous = '';
    let paintedRegion = '';
    // Keep just the newest pending view during a drag or a burst of resize events.
    function send(value: PreviewRequest) {
      // A queued request may follow a different region by the time the worker is free.
      const reuseSources = paintedRegion === JSON.stringify(value.region);
      if (reuseSources && value.mode === 'wipe') {
        setRendered(value);
        return;
      }
      busy = true;
      worker.postMessage({ ...value, reuseSources });
    }
    request.current = value => {
      const key = JSON.stringify(value);
      if (previous === key) return;
      previous = key;
      if (busy) queued = value;
      else send(value);
    };
    worker.onmessage = ({ data }: MessageEvent<ImageInfo | PreviewReply | { error: string }>) => {
      if ('error' in data) {
        setError(data.error);
        worker.terminate();
      } else if ('frames' in data) {
        const { region, mode } = data;
        const { width, height } = region;
        canvases.current.forEach((canvas, index) => {
          if (!canvas || (data.reuseSources && index !== 2)) return;
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
          place(canvas, region);
          const frame = data.frames[index];
          if (frame) canvas.getContext('2d')!.putImageData(frame, 0, 0);
        });
        paintedRegion = JSON.stringify(region);
        setRendered({ region, mode });
        busy = false;
        if (queued) { send(queued); queued = undefined; }
      } else if (waiting) {
        busy = false;
        if (queued) { send(queued); queued = undefined; }
      } else setResult(data);
    };
    worker.onerror = () => setError('The image preview could not be generated.');
    let disposed = false;
    async function load() {
      if (!diff.svg) {
        const before = icon ? icon.before?.decode() : diff.before.bytes;
        const after = icon ? icon.after?.decode() : diff.after.bytes;
        worker.postMessage({ before, after });
        return;
      }
      const before = await svgBitmap(diff.before.text);
      let after: ImageBitmap | undefined;
      try {
        if (disposed) return;
        after = await svgBitmap(diff.after.text);
        if (!disposed) worker.postMessage({ before, after }, [before, after].filter(b => b !== undefined));
      } finally {
        before?.close();
        after?.close();
      }
    }
    load().catch(reason => { if (!disposed) setError(reason.message || 'Unable to decode image.'); });
    return () => {
      disposed = true;
      request.current = () => {};
      worker.terminate();
    };
  }, [diff, icon]);

  useEffect(() => {
    if (error && diff.svg) fallback(error);
  }, [error, diff.svg, fallback]);

  useLayoutEffect(() => {
    const kept = restored.current;
    if (!kept) return;
    canvases.current.forEach((canvas, index) => {
      const frame = kept.frames[index];
      if (!canvas || !frame?.width) return;
      canvas.width = frame.width;
      canvas.height = frame.height;
      place(canvas, kept.rendered.region);
      canvas.getContext('2d')!.drawImage(frame, 0, 0);
    });
  }, []);
  useLayoutEffect(() => {
    view.keep = () => {
      if (!result || !rendered || error) return;
      const frames = canvases.current.map(canvas => {
        if (!canvas?.width || !canvas.height) return;
        const copy = new OffscreenCanvas(canvas.width, canvas.height);
        copy.getContext('2d')!.drawImage(canvas, 0, 0);
        return copy;
      });
      const sizes = [diff.before, diff.after].map(version => version.bytes?.byteLength ?? (version.text?.length ?? 0) * 2);
      view.kept = { diff, size: icon?.size, result, rendered, fit, frames, time: performance.now(),
        bytes: frames.reduce((total, frame) => total + (frame ? frame.width * frame.height * 4 : 0), sizes[0] + sizes[1]) };
    };
    return () => { view.keep = undefined; };
  });
  // Scroll before the visible region is measured below.
  useLayoutEffect(() => {
    if (result) viewports.current.forEach(node => node?.scrollTo(view.left ?? 0, view.top ?? 0));
  }, [result, view]);

  useLayoutEffect(() => {
    if (!result) return;
    const node = viewports.current.find(Boolean);
    if (!node) return;
    const handleWidth = parseFloat(getComputedStyle(node).getPropertyValue('--wipe-handle-size'));
    let previous: PreviewRequest['region'] | undefined;
    function update() {
      if (!node || !result || !node.clientWidth || !node.clientHeight) return;
      const next = Math.max(0.001, Math.min(1, (node.clientWidth - handleWidth - 2) / result.width,
        (node.clientHeight - 16) / result.height));
      setFit(next);
      if (zoom === undefined && next !== scale) return;
      const region = previewRegion(result.width, result.height, scale, devicePixelRatio,
        node.scrollLeft, node.scrollTop, node.clientWidth, node.clientHeight, previous);
      previous = region;
      request.current({ region, mode });
    }
    let media: MediaQueryList;
    function densityChanged() {
      media = matchMedia('(resolution: ' + devicePixelRatio + 'dppx)');
      media.addEventListener('change', densityChanged, { once: true });
      update();
    }
    densityChanged();
    const observer = new ResizeObserver(() => { previous = undefined; update(); });
    observer.observe(node);
    node.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', densityChanged);
      node.removeEventListener('scroll', update);
    };
  }, [result, mode, scale, zoom]);

  // React clears the refs on unmount. Capture this comparison's surfaces while they are attached.
  useLayoutEffect(() => {
    if (!result) return;
    const surfaces = canvases.current.slice();
    return () => {
      for (const canvas of surfaces) if (canvas) canvas.width = canvas.height = 0;
    };
  }, [result]);

  useEffect(() => { Object.assign(view, { zoom, wipe }); }, [view, zoom, wipe]);

  useLayoutEffect(() => {
    if (mode !== 'wipe' || !rendered || rendered.mode !== 'wipe') return;
    const [before, after, output] = canvases.current;
    const context = output?.getContext('2d');
    if (!context) return;
    const { width, height, x, fullWidth } = rendered.region;
    const split = Math.min(width, Math.max(0, Math.round(fullWidth * wipe / 100) - x));
    context.clearRect(0, 0, width, height);
    if (before && split) context.drawImage(before, 0, 0, split, height, 0, 0, split, height);
    if (after && split < width) context.drawImage(after, split, 0, width - split, height, split, 0, width - split, height);
  }, [mode, rendered, wipe]);

  if (error) return <Empty title="Image preview unavailable" detail={error + ' ' + fileDetails(diff)} />;
  if (!result) return <Empty title="Comparing images…" />;
  const dimensions = [result.oldSize, result.newSize, [result.width, result.height]];
  const pending = rendered?.mode !== mode;
  const hotspots = [icon?.before?.hotspot, icon?.after?.hotspot];
  const moved = hotspots[0] && hotspots[1] && hotspots[0] !== hotspots[1];
  return <div className="image-review">
    <div className="image-tools">
      <span>{result.changed ? result.changed.toLocaleString() + ' changed pixels' : moved ? 'Same pixels' : 'No visual change'}
        {moved && ' · Hotspot moved'}</span>
      <div className="image-controls">
        <label>Diff mode <select value={mode} onChange={event => changeMode(event.target.value as ImageDiffMode)}>
          <option value="inversion">Inversion-adjusted</option>
          <option value="exact">Exact pixel mask</option>
          <option value="magnitude">Change magnitude</option>
          <option value="wipe">Before / after wipe</option>
        </select></label>
        <div className="segmented">
          <button className="icon" aria-label="Zoom out" onClick={() => setZoom(Math.max(.05, scale / 1.25))}><ZoomOut size={16} /></button>
          <button onClick={() => setZoom(1)} title="Actual size">{Math.round(scale * 100)}%</button>
          <button className="icon" aria-label="Zoom in" onClick={() => setZoom(Math.min(8, scale * 1.25))}><ZoomIn size={16} /></button>
          <button className="icon" aria-label="Fit images" onClick={() => setZoom(undefined)}><Scan size={16} /></button>
        </div>
      </div>
    </div>
    <div className="image-panels">{['Before', 'After', 'Diff'].map((title, index) => <section key={title}>
      <header><strong>{title}</strong>{dimensions[index][0] > 0 && <span>
        {dimensions[index].join(' × ') + (result.animated[index] ? ' · first frame' : '')}
        {hotspots[index] && ' · Hotspot ' + hotspots[index]}
      </span>}</header>
      {dimensions[index][0] > 0 ? <div ref={node => { viewports.current[index] = node; }} className="image-viewport" tabIndex={0}
        aria-label={title + ' image viewport'} onScroll={event => {
          const { scrollLeft, scrollTop } = event.currentTarget;
          view.left = scrollLeft;
          view.top = scrollTop;
          viewports.current.forEach(other => {
            if (other && other !== event.currentTarget && (other.scrollLeft !== scrollLeft || other.scrollTop !== scrollTop)) {
              other.scrollTo(scrollLeft, scrollTop);
            }
          });
        }} onPointerDown={event => {
          if (event.button !== 0 || event.target !== canvases.current[index]) return;
          const node = event.currentTarget;
          drag.current = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop };
          node.setPointerCapture(event.pointerId);
        }} onPointerMove={event => {
          const start = drag.current;
          if (start) event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
        }} onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}>
        <div className="image-stage">
          <div className="image-frame" style={{ width: result.width * scale, height: result.height * scale }}>
            <canvas ref={node => { canvases.current[index] = node; }}
              style={{ position: 'absolute', visibility: !rendered || (index === 2 && pending) ? 'hidden' : undefined }}
              aria-label={title + ' image'} />
            {index === 2 && mode === 'wipe' && !pending && <>
              <input className="image-wipe-control" type="range" min={0} max={100} value={wipe}
                aria-label="Before and after wipe" aria-valuetext={`${wipe}% before, ${100 - wipe}% after`}
                onChange={event => setWipe(event.target.valueAsNumber)} />
              <span className="wipe-divider" style={{ left: wipe + '%' }} aria-hidden="true">
                <span className="wipe-handle"><ChevronsLeftRight size={18} /></span>
              </span>
            </>}
          </div>
        </div>
      </div> : <div className="image-missing">{icon ? icon.size + (index ? ' removed' : ' added') : 'No image'}</div>}
    </section>)}</div>
    {mode !== 'wipe' && <div className="image-legend" role="status">
      <span className="legend-added">Added area</span><span className="legend-removed">Removed area</span>
      {pending ? <span>Updating diff…</span> : mode === 'magnitude' ? <span>Brighter pixels changed more</span> :
        <><span className="legend-modified">{mode === 'inversion' && result.inverted ? 'Remaining change' : 'Modified pixel'}</span>
          {mode === 'inversion' && result.oldSize[0] > 0 && result.newSize[0] > 0 &&
            <span>{mode === 'inversion' && result.inverted ? 'Color inversion compensated' : 'No color inversion detected. Showing exact changes.'}</span>}</>}
    </div>}
  </div>;
}

function AudioPlayer({ title, version, onPlay }: {
  title: string; version: AudioVersion; onPlay: (player: HTMLAudioElement) => void;
}) {
  const player = useRef<HTMLAudioElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = player.current;
    if (!element) return;
    const url = URL.createObjectURL(new Blob([version.bytes], { type: version.mime }));
    setFailed(false);
    element.src = url;
    return () => {
      element.pause();
      element.removeAttribute('src');
      element.load();
      URL.revokeObjectURL(url);
    };
  }, [version]);

  return <>
    <audio ref={player} aria-label={title + ' audio'} controls controlsList="nodownload" preload="metadata"
      hidden={failed} onError={() => setFailed(true)} onPlay={event => onPlay(event.currentTarget)} />
    {failed && <p role="status">This audio file could not be played. It may be damaged or use an unsupported codec.</p>}
  </>;
}

function unavailableAudioMessage(version: Version) {
  switch (version.kind) {
    case 'missing': return 'No file';
    case 'lfs': return 'Git LFS pointer';
    case 'large': return 'File exceeds the 24 MiB preview limit.';
    default: return 'No audio preview for this version.';
  }
}

function AudioDiff({ diff }: { diff: Diff }) {
  const panels = useRef<HTMLDivElement>(null);
  function pauseOther(player: HTMLAudioElement) {
    if (player.paused) return;
    panels.current?.querySelectorAll('audio').forEach(other => {
      if (other !== player) other.pause();
    });
  }

  return <div className="audio-review">
    <div className="audio-panels" ref={panels}>
      {([['Before', diff.before], ['After', diff.after]] as const).map(([title, version]) =>
        <section key={title} aria-label={title}>
          <header><strong>{title}</strong>{version.kind !== 'missing' && <span>{version.size.toLocaleString()} bytes</span>}</header>
          <div className="audio-preview">
            {version.kind === 'audio' ? <AudioPlayer title={title} version={version} onPlay={pauseOther} />
              : <p>{unavailableAudioMessage(version)}</p>}
          </div>
        </section>)}
    </div>
  </div>;
}

function fileDetails(diff: Diff) {
  const description = (value: Version) => value.kind === 'missing' ? 'missing' :
    value.size.toLocaleString() + ' bytes' + (value.kind === 'lfs' ? ' · LFS pointer' : '');
  return 'Before: ' + description(diff.before) + ' · After: ' + description(diff.after);
}

export function ReviewPane({ change, diff, error, busy, onAction, fileHistory, textMode, setTextMode, imageView, hunkActions }: {
  imageView: ImageView; hunkActions?: HunkActions;
  textMode: TextDiffMode; setTextMode: (value: TextDiffMode) => void;
  change?: Change; diff?: Diff; error?: string; busy: boolean;
  onAction: (value: Action) => void; fileHistory?: (path: string) => void;
}) {
  const [source, setSource] = useState(false);
  const [failure, setFailure] = useState('');
  const [size, setSize] = useState<string>();
  const activeHunk = useActiveHunk();
  useEffect(() => {
    if (activeHunk >= 0 && diff?.svg) setSource(true);
  }, [activeHunk, diff?.svg]);
  useEffect(() => { setFailure(''); setSize(undefined); }, [diff]);
  const icons = useMemo(() => {
    if (diff?.kind !== 'image' || !change || !/\.(ico|icns|cur)$/i.test(change.path)) return;
    try { return iconChoices(diff.before.bytes, diff.after.bytes); }
    catch (reason) { return (reason as Error).message; }
  }, [diff, change?.path]);
  const menu = typeof icons === 'string' ? undefined : icons;
  const icon = menu?.choices.find(item => item.size === size) ?? menu?.initial;
  const preview = diff?.svg && !source && !failure;
  if (!change) return <Empty title="No file selected" detail="Select a changed file to review its diff." />;
  return <>
    <div className="file-header">
      <div className="file-heading"><span className="file-symbol"><FileIcon path={change.path} size={19} /></span>
        <div><h2>{filename(change.path)}</h2><p title={change.path}>{change.oldPath ? change.oldPath + ' → ' : ''}{change.path}</p></div>
      </div>
      <div className="file-actions">
        {fileHistory && <button onClick={() => fileHistory(change.path)}>File history</button>}
        {menu && menu.choices.length > 1 && <label className="diff-mode">Size
          <select value={icon?.size} onChange={event => setSize(event.target.value)}>
            {menu.choices.map(item => <option key={item.size} value={item.size}>
              {item.size}{!item.before ? ' (added)' : !item.after ? ' (removed)' : ''}
            </option>)}
          </select>
        </label>}
        {diff?.svg && <div className="segmented" aria-label="SVG view">
          <button aria-pressed={preview} onClick={() => { setFailure(''); setSource(false); }}>Preview</button>
          <button aria-pressed={!preview} onClick={() => setSource(true)}>Source</button>
        </div>}
        {diff?.kind === 'text' && !preview && <label className="diff-mode">Text diff <select value={textMode}
          onChange={event => setTextMode(event.target.value as TextDiffMode)}>
          <option value="unified">Unified</option>
          <option value="split">Side-by-side</option>
          <option value="wipe">Before / after wipe</option>
        </select></label>}
        {(change.area === 'unstaged' || change.area === 'untracked') && <>
          <button disabled={busy} onClick={() => onAction({ name: 'discard', change })}>Discard</button>
          <button className="primary" disabled={busy} onClick={() => onAction({ name: 'stage', change })}><Plus size={15} /> Stage file</button>
        </>}
        {change.area === 'staged' && <button disabled={busy} onClick={() => onAction({ name: 'unstage', change })}><Minus size={15} /> Unstage file</button>}
      </div>
    </div>
    {failure && <div className="svg-fallback" role="status">SVG preview unavailable. {failure}</div>}
    {error ? <Empty title="Could not load the diff" detail={error} /> : !diff ? <Empty title="Loading diff…" /> :
      typeof icons === 'string' ? <Empty title="Icon preview unavailable" detail={icons} /> :
      diff.kind === 'image' || preview ? <ImageDiff diff={diff} view={imageView} icon={icon} fallback={setFailure} /> : diff.kind === 'audio' ? <AudioDiff diff={diff} /> : diff.kind === 'text'
        ? <TextDiff diff={diff} change={change} mode={textMode} action={onAction} busy={busy} hunkActions={hunkActions} />
        : <Empty title={diff.note ?? 'Binary file'} detail={fileDetails(diff)} />}
  </>;
}

export function ConflictPane({ conflict, change, operation, onAction, busy, error, draft, update, actions }: {
  /** Extra controls for the file header, such as agent actions. They receive the current Working result. */
  actions?: (working: string) => ReactNode;
  draft?: { original: Conflict; text: string }; update: (draft?: { original: Conflict; text: string }) => void;
  conflict?: Conflict; change: Change; operation?: Operation; onAction: (value: Action) => void; busy: boolean; error?: string;
}) {
  if (!conflict) return <Empty title={error ? 'Could not load conflict' : 'Loading conflict…'} detail={error} />;
  const text = [conflict.base, conflict.current, conflict.incoming, conflict.result]
    .every(version => version.kind === 'text' || version.kind === 'missing');
  const rebase = operation?.kind === 'rebase';
  const stale = draft && (['base', 'current', 'incoming', 'result'] as const).some(key =>
    draft.original[key].kind !== conflict[key].kind || draft.original[key].text !== conflict[key].text);
  const result = (!stale ? draft?.text : undefined) ?? conflict.result.text ?? '';
  return <section className="conflict-pane">
    <div className="file-header">
      <div className="file-heading"><span className="file-symbol"><FileWarning size={19} /></span><div><h2>{filename(change.path)}</h2><p>{change.path}</p></div></div>
      <div className="file-actions">{actions?.(result)}
        <button className="danger" disabled={busy} onClick={() => onAction({ name: 'resolve', change, resolution: 'delete' })}>Resolve as deleted</button></div>
    </div>
    <div className="conflict-sides">
      {([
        ['base', 'Common base'],
        ['current', rebase ? 'Upstream / rebased history' : 'Current branch (HEAD)'],
        ['incoming', rebase ? 'Commit being replayed' : operation?.kind === 'revert' ? 'Inverse change' : 'Incoming change'],
      ] as const).map(([key, label]) => {
        const version = conflict[key];
        return <section key={key}>
          <h3>{label}</h3>
          <pre>{version.kind === 'text' ? <Marked id={conflictId(key)} text={version.text ?? ''} /> : version.kind === 'missing' ? 'File missing' : 'Binary file · ' + version.size.toLocaleString() + ' bytes'}</pre>
          {key !== 'base' && <button disabled={busy} onClick={() => onAction({ name: 'resolve', change, resolution: key })}>
            {version.kind === 'missing' ? 'Use deletion' : 'Use this version'}</button>}
        </section>;
      })}
    </div>
    {stale && <div className="conflict-result" role="alert">
      This conflict changed while you were editing. Review your saved edits before continuing.
      <textarea readOnly aria-label="Saved conflict edits" value={draft.text} />
      {text && <button onClick={() => update({ original: conflict, text: draft.text })}>Restore edits in editor</button>}
      <button onClick={() => update()}>Discard saved edits</button>
    </div>}
    {text && <div className="conflict-result"><label htmlFor="working-result">Working result</label>
      <textarea id="working-result" spellCheck={false} value={result} readOnly={stale || busy}
        onChange={event => update({ original: conflict, text: event.target.value })} />
      <button className="primary" disabled={busy || stale}
        onClick={() => onAction({ name: 'resolve', change, resolution: 'edit', value: result })}>Stage resolved file</button>
    </div>}
  </section>;
}
