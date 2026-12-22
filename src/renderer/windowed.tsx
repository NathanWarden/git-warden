import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

const block = 64;
/** The height of a table row, set in style.css for windowed code. */
const rowHeight = 22;
/** Diffs and lists at or below this many rows are drawn in full. */
const fullLimit = 500;

/** The visible part of `root` in pixels, rounded outward to whole steps plus one step of overscan. */
function useViewport(root: RefObject<HTMLElement | null>, enabled: boolean, step: number) {
  const [range, setRange] = useState([0, step * 3]);
  useLayoutEffect(() => {
    const node = root.current;
    if (!enabled || !node) return;
    const parent = node.closest<HTMLElement>('.history-diffs') ?? node.closest<HTMLElement>('.text-diff,.sidebar-scroll');
    if (!parent) return;
    function update() {
      const top = parent!.getBoundingClientRect().top - node!.getBoundingClientRect().top;
      const start = Math.max(0, Math.floor(top / step) - 1) * step;
      const end = Math.max(0, Math.ceil((top + parent!.clientHeight) / step) + 1) * step;
      setRange(old => old[0] === start && old[1] === end ? old : [start, end]);
    }
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    observer.observe(node);
    update();
    parent.addEventListener('scroll', update);
    return () => { observer.disconnect(); parent.removeEventListener('scroll', update); };
  });
  return range;
}

/** Retain the visible rows, an overscan block and the active Find row for scrollIntoView. */
export function Windowed<T>({ rows, children, table = false, active = -1 }: {
  rows: T[]; children: (row: T, index: number) => ReactNode; table?: boolean; active?: number;
}) {
  const root = useRef<HTMLElement | null>(null);
  const height = table ? rowHeight : 46;
  const large = rows.length > fullLimit;
  const [top, bottom] = useViewport(root, large, block * height);
  const content: ReactNode[] = [];
  let cursor = 0;
  function gap(end: number) {
    if (end <= cursor) return;
    const style = { height: (end - cursor) * height };
    content.push(table ? <tr key={'gap' + cursor} style={style} aria-hidden="true"><td colSpan={4} /></tr>
      : <div key={'gap' + cursor} style={style} aria-hidden="true" />);
    cursor = end;
  }
  function render(index: number) {
    gap(index);
    content.push(<Fragment key={index}>{children(rows[index], index)}</Fragment>);
    cursor++;
  }
  const start = large ? Math.min(rows.length, top / height) : 0;
  const end = large ? Math.min(rows.length, bottom / height) : rows.length;
  if (active >= 0 && active < start) render(active);
  for (let i = start; i < end; i++) render(i);
  if (active >= end && active < rows.length) render(active);
  gap(rows.length);
  const attach = (node: HTMLElement | null) => { root.current = node; };
  const className = large ? 'windowed' : undefined;
  return table ? <tbody ref={attach} className={className}>{content}</tbody>
    : <div ref={attach} className={className}>{content}</div>;
}

/**
 * Draws the hunks near the viewport, plus the one with the active Find match, once a diff is long. `rows` holds the
 * number of rows in each hunk and must keep its identity while the hunks are unchanged.
 */
export function WindowedHunks({ rows, active, children }: {
  rows: number[]; active: number; children: (index: number) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const large = useMemo(() => rows.reduce((total, count) => total + count, 0) > fullLimit, [rows]);
  const [top, bottom] = useViewport(root, large, 512);
  const [version, redraw] = useState(0);
  const heights = useMemo(() => new Map<number, number>(), [rows]);
  // The header, borders and margin around a hunk's rows. Corrected from the hunks that have been drawn.
  const chrome = useRef(80);
  const offsets = useMemo(() => {
    const values = [0];
    rows.forEach((count, index) => values.push(values[index] + (heights.get(index) ?? count * rowHeight + chrome.current)));
    return values;
  }, [rows, heights, version]);

  useLayoutEffect(() => {
    if (!large) return;
    let changed = false;
    for (const slot of root.current!.querySelectorAll<HTMLElement>(':scope > .hunk-slot')) {
      const index = Number(slot.dataset.hunk);
      const { height } = slot.getBoundingClientRect();
      // A hidden tab has no height to measure. The last hunk can lack the margin the others have.
      if (!height || Math.abs(height - (offsets[index + 1] - offsets[index])) < 0.5) continue;
      heights.set(index, height);
      if (index < rows.length - 1) chrome.current = height - rows[index] * rowHeight;
      changed = true;
    }
    if (changed) redraw(value => value + 1);
  });

  const content: ReactNode[] = [];
  let cursor = 0;
  function gap(end: number) {
    if (end > cursor) content.push(<div key={'gap' + cursor} style={{ height: offsets[end] - offsets[cursor] }} aria-hidden="true" />);
    cursor = end;
  }
  rows.forEach((_count, index) => {
    if (large && index !== active && (offsets[index + 1] <= top || offsets[index] >= bottom)) return;
    gap(index);
    content.push(<div className="hunk-slot" key={index} data-hunk={index}>{children(index)}</div>);
    cursor = index + 1;
  });
  gap(rows.length);
  return <div ref={root} className={large ? 'windowed-hunks' : undefined}>{content}</div>;
}
