import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';

const widthKey = 'sidebar-width';
const minWidth = 235;
/** Space the review pane keeps. style.css applies the same limits, so a saved width returns once the window has room for it. */
const reviewWidth = 480;
const step = 16;

/** The divider on the sidebar's right edge. It sets a CSS variable directly so dragging does not redraw the diff's React tree. */
export function SidebarResizer() {
  const handle = useRef<HTMLDivElement>(null);
  const grab = useRef<number>(undefined);
  const [size, setSize] = useState({ width: minWidth, max: minWidth });
  const sidebar = () => handle.current!.parentElement!;
  const workspace = () => sidebar().parentElement!;
  const maxWidth = () => Math.max(minWidth, workspace().clientWidth - reviewWidth);
  const currentWidth = () => sidebar().getBoundingClientRect().width;

  useLayoutEffect(() => {
    try {
      const saved = Number(localStorage.getItem(widthKey));
      if (saved > 0) workspace().style.setProperty('--sidebar-width', saved + 'px');
    } catch { /* Start at the default width. */ }
    const observer = new ResizeObserver(() => setSize({ width: Math.round(currentWidth()), max: maxWidth() }));
    observer.observe(sidebar());
    observer.observe(workspace());
    return () => observer.disconnect();
  }, []);

  function resize(width: number) {
    workspace().style.setProperty('--sidebar-width', Math.round(Math.max(minWidth, Math.min(width, maxWidth()))) + 'px');
  }
  function save() {
    try { localStorage.setItem(widthKey, String(Math.round(currentWidth()))); }
    catch { /* Keep the width for this session. */ }
  }
  function reset() {
    workspace().style.removeProperty('--sidebar-width');
    try { localStorage.removeItem(widthKey); }
    catch { /* Keep the default for this session. */ }
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grab.current = event.clientX - currentWidth();
  }
  function move(event: PointerEvent) {
    if (grab.current === undefined) return;
    const width = event.clientX - grab.current;
    if (Math.abs(width - currentWidth()) >= 1) resize(width);
  }
  function stop() {
    if (grab.current === undefined) return;
    grab.current = undefined;
    // A click without a drag leaves the default width in place.
    if (workspace().style.getPropertyValue('--sidebar-width')) save();
  }
  function press(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const width = { ArrowLeft: currentWidth() - step, ArrowRight: currentWidth() + step, Home: minWidth, End: maxWidth() }[event.key];
    if (width === undefined) return;
    event.preventDefault();
    resize(width);
    save();
  }

  // Preventing the default mouse press keeps focus where it was, such as in the file list or a commit message.
  return <div ref={handle} className="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="Resize sidebar"
    aria-valuemin={minWidth} aria-valuemax={size.max} aria-valuenow={size.width} tabIndex={0} title="Drag to resize. Double-click to reset."
    onMouseDown={event => event.preventDefault()} onDoubleClick={reset} onKeyDown={press}
    onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop} />;
}
