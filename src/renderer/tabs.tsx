import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { FolderGit2, Plus, TriangleAlert, X } from 'lucide-react';
import type { Repository } from '../shared';

export interface RepositoryTab {
  path: string;
  name: string;
  repository?: Repository;
  selectedPath?: string;
  error?: string;
}

export function RepositoryTabs({ tabs, activePath, disabled, select, close, move, open }: {
  tabs: RepositoryTab[]; activePath: string | null; disabled: boolean;
  select: (path: string) => void; close: (path: string) => void; move: (path: string, index: number) => void; open: () => void;
}) {
  const strip = useRef<HTMLElement>(null);
  const dragged = useRef<string>(undefined);
  const pointer = useRef(0);
  const keyboardFocus = useRef<HTMLButtonElement>(undefined);
  const [insertion, setInsertion] = useState<number>();
  const [scrollDirection, setScrollDirection] = useState(0);

  function insertionAt(nav: HTMLElement, x: number) {
    const rows = Array.from(nav.querySelectorAll('.repo-tab'));
    const index = rows.findIndex(row => {
      const bounds = row.getBoundingClientRect();
      return x < bounds.left + bounds.width / 2;
    });
    return index < 0 ? rows.length : index;
  }

  useEffect(() => {
    if (!scrollDirection) return;
    const timer = window.setInterval(() => {
      const nav = strip.current;
      if (!nav) return;
      nav.scrollLeft += scrollDirection * 8;
      setInsertion(insertionAt(nav, pointer.current));
    }, 16);
    return () => window.clearInterval(timer);
  }, [scrollDirection]);

  useLayoutEffect(() => {
    const button = keyboardFocus.current;
    keyboardFocus.current = undefined;
    button?.focus();
  }, [tabs]);

  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activePath]);

  function clearDropTarget() {
    setInsertion(undefined);
    setScrollDirection(0);
  }

  function endDrag() {
    dragged.current = undefined;
    clearDropTarget();
  }

  function dragOver(event: DragEvent<HTMLElement>) {
    if (!dragged.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    pointer.current = event.clientX;
    setInsertion(insertionAt(event.currentTarget, event.clientX));
    const bounds = event.currentTarget.getBoundingClientRect();
    setScrollDirection(event.clientX < bounds.left + 28 ? -1 : event.clientX > bounds.right - 28 ? 1 : 0);
  }

  function drop(event: DragEvent<HTMLElement>) {
    const path = dragged.current;
    if (!path) return;
    event.preventDefault();
    const from = tabs.findIndex(tab => tab.path === path);
    const slot = insertionAt(event.currentTarget, event.clientX);
    endDrag();
    if (from >= 0) move(path, slot > from ? slot - 1 : slot);
  }

  return <nav ref={strip} className="tabs" aria-label="Open repositories" onDragOver={dragOver} onDrop={drop}
    onDragLeave={event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      clearDropTarget();
    }}>
    {tabs.map((tab, index) =>
      <div className="repo-tab" data-active={tab.path === activePath} key={tab.path}
        data-drop-edge={index === insertion ? 'before' : index === tabs.length - 1 && insertion === tabs.length ? 'after' : undefined}>
        <button className="repo-tab-button" onClick={() => select(tab.path)} draggable
          aria-current={tab.path === activePath ? 'page' : undefined} title={tab.path}
          aria-label={tab.error ? tab.name + ', unavailable' : undefined}
          aria-keyshortcuts="Control+Shift+ArrowLeft Control+Shift+ArrowRight Meta+Shift+ArrowLeft Meta+Shift+ArrowRight"
          onKeyDown={event => {
            if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey ||
              (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
            event.preventDefault();
            const target = index + (event.key === 'ArrowLeft' ? -1 : 1);
            if (target < 0 || target >= tabs.length) return;
            keyboardFocus.current = event.currentTarget;
            move(tab.path, target);
          }}
          onDragStart={event => {
            dragged.current = tab.path;
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-git-warden-tab', 'tab');
          }}
          onDragEnd={endDrag}>
          {tab.error ? <TriangleAlert className="tab-warning" size={16} /> : <FolderGit2 size={16} />}
          <span className="repo-tab-name">{tab.name}</span>
        </button>
        <button className="icon close-tab" aria-label={'Close ' + tab.name} onClick={() => close(tab.path)}><X size={14} /></button>
      </div>)}
    <button className="icon new-tab" title="Open repository" aria-label="Open repository" disabled={disabled} onClick={open}><Plus size={17} /></button>
  </nav>;
}
