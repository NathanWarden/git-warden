import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

const block = 64;

/** Retain the visible rows, an overscan block and the active Find row for scrollIntoView. */
export function Windowed<T>({ rows, children, table = false, active = -1 }: {
  rows: T[]; children: (row: T, index: number) => ReactNode; table?: boolean; active?: number;
}) {
  const root = useRef<HTMLElement | null>(null);
  const height = table ? 22 : 46;
  const large = rows.length > 500;
  const [range, setRange] = useState([0, block * 3]);
  useLayoutEffect(() => {
    const node = root.current;
    if (!large || !node) return;
    const parent = node.closest<HTMLElement>('.history-diffs') ?? node.closest<HTMLElement>('.text-diff,.sidebar-scroll');
    if (!parent) return;
    function update() {
      const top = parent!.getBoundingClientRect().top - node!.getBoundingClientRect().top;
      const start = Math.max(0, Math.floor(top / height / block) - 1) * block;
      const end = Math.max(0, Math.ceil((top + parent!.clientHeight) / height / block) + 1) * block;
      setRange(old => old[0] === start && old[1] === end ? old : [start, end]);
    }
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    observer.observe(node);
    update();
    parent.addEventListener('scroll', update);
    return () => { observer.disconnect(); parent.removeEventListener('scroll', update); };
  });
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
  const start = large ? Math.min(rows.length, range[0]) : 0;
  const end = large ? Math.min(rows.length, range[1]) : rows.length;
  if (active >= 0 && active < start) render(active);
  for (let i = start; i < end; i++) render(i);
  if (active >= end && active < rows.length) render(active);
  gap(rows.length);
  const attach = (node: HTMLElement | null) => { root.current = node; };
  const className = large ? 'windowed' : undefined;
  return table ? <tbody ref={attach} className={className}>{content}</tbody>
    : <div ref={attach} className={className}>{content}</div>;
}
