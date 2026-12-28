import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Search, X } from 'lucide-react';
import type { Change } from '../shared';
import { FileIcon, filename } from './review';
import { Windowed } from './windowed';

const areaNames = { conflict: 'Conflicts', staged: 'Staged', unstaged: 'Unstaged', untracked: 'Untracked', history: 'Changed files' } as const;
export const fileKey = (change: Pick<Change, 'area' | 'path'>) => JSON.stringify([change.area, change.path]);
export const isWorktreeFile = (area: Change['area']) => area === 'unstaged' || area === 'untracked';
export type FileAction = 'stage' | 'unstage' | 'discard' | 'ignore';
interface FileSelection { keys: Set<string>; current?: string; anchor?: string; version: number }
interface FileMenuPosition { key: string; trigger: HTMLButtonElement; x: number; y: number }

function FileMenu({ position, area, discardLabel, onClose, onAction }: {
  position: FileMenuPosition; area: Change['area']; discardLabel: string; onClose: () => void; onAction: (action: FileAction) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    menu.style.left = `${Math.max(4, Math.min(position.x, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(position.y, innerHeight - menu.offsetHeight - 4))}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }, [position]);
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) onClose();
    }
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);
  function invoke(action: FileAction) {
    onClose();
    position.trigger.focus({ preventScroll: true });
    onAction(action);
  }
  return createPortal(<div className="file-menu popover" ref={ref} role="menu" aria-label="File actions"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) onClose(); }}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        onClose(); position.trigger.focus({ preventScroll: true });
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll('button')];
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        items[(items.indexOf(document.activeElement as HTMLButtonElement) + offset + items.length) % items.length]?.focus();
      }
    }}>
    {area === 'staged' ? <button role="menuitem" onClick={() => invoke('unstage')}>Unstage <kbd>Ctrl+T</kbd></button>
      : <button role="menuitem" onClick={() => invoke('stage')}>Stage <kbd>Ctrl+T</kbd></button>}
    <button role="menuitem" onClick={() => invoke('ignore')}>Ignore…</button>
    {isWorktreeFile(area) && <button role="menuitem" className="danger" onClick={() => invoke('discard')}>
      {discardLabel} <kbd>Ctrl+J</kbd>
    </button>}
  </div>, document.body);
}

/** Whether a file's path, or its path before a rename, contains the filter text. */
export function matchesFileFilter(change: Change, query: string) {
  const text = query.trim().toLowerCase();
  return change.path.toLowerCase().includes(text) || Boolean(change.oldPath?.toLowerCase().includes(text));
}

/** The filter above a file list. Enter opens the first match. */
export function FileFilter({ query, update, shown, total, input, open, close }: {
  query: string; update: (query: string) => void; shown: number; total: number;
  input: RefObject<HTMLInputElement | null>; open: () => void; close: () => void;
}) {
  return <div className="file-search" role="search" aria-label="Filter files">
    <label className="search-box"><Search size={15} />
      <input ref={input} aria-label="Filter files" placeholder="Filter files" value={query} spellCheck={false}
        onChange={event => update(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); open(); }
          else if (event.key === 'Escape') { event.preventDefault(); close(); }
        }} />
    </label>
    <span role="status">{query.trim() ? `${shown.toLocaleString()} of ${total.toLocaleString()}` : ''}</span>
    <button className="icon" aria-label="Close file filter" title="Close (Esc)" onClick={close}><X size={16} /></button>
  </div>;
}

export function FileList({ changes, current, selection, actionsAvailable, onSelect, onAction, follow }: {
  /** Keep the current file in view as it changes. */
  follow?: boolean; changes: Change[]; current?: string; selection: Set<string>; actionsAvailable: boolean;
  onSelect: (change: Change, group: Change[], toggle?: boolean, extend?: boolean) => void;
  onAction: (action: FileAction) => void;
}) {
  const [menu, setMenu] = useState<FileMenuPosition>();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (follow) root.current!.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [follow, current]);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const menuChange = menu && changes.find(item => fileKey(item) === menu.key);
  const unstaged = changes.filter(item => item.area === 'unstaged');
  const untracked = changes.filter(item => item.area === 'untracked');
  const worktreeFiles = [...unstaged, ...untracked];
  const discarding = unstaged.some(item => selection.has(fileKey(item)));
  const deleting = untracked.some(item => selection.has(fileKey(item)));
  const discardLabel = deleting ? discarding ? 'Discard changes and delete untracked files' : 'Delete untracked files'
    : 'Discard unstaged changes';
  useEffect(() => {
    if (!actionsAvailable || (menu && !menuChange)) closeMenu();
  }, [actionsAvailable, closeMenu, menu, menuChange]);
  function openMenu(change: Change, group: Change[], trigger: HTMLButtonElement, x: number, y: number) {
    if (!actionsAvailable || change.area === 'conflict') return;
    const key = fileKey(change);
    if (!selection.has(key)) onSelect(change, group);
    setMenu({ key, trigger, x, y });
  }
  return <div className="file-list" ref={root}>
    {(Object.keys(areaNames) as Change['area'][]).map(area => {
      const files = changes.filter(change => change.area === area);
      const group = isWorktreeFile(area) ? worktreeFiles : files;
      return files.length ? <section key={area}>
        <h3>{areaNames[area]} <span>{files.length}</span></h3>
        <Windowed rows={files} active={follow ? files.findIndex(item => fileKey(item) === current) : -1}>{change => {
          const key = fileKey(change);
          const directory = change.path.includes('/') ? change.path.slice(0, change.path.lastIndexOf('/')) : '';
          return <button key={key} className="file-row" aria-current={key === current ? 'true' : undefined}
            aria-pressed={selection.has(key)} aria-haspopup={change.area !== 'conflict' && change.area !== 'history' ? 'menu' : undefined}
            title={(change.oldPath ? change.oldPath + ' → ' : '') + change.path}
            onClick={event => onSelect(change, group, event.ctrlKey || event.metaKey, event.shiftKey)}
            onContextMenu={event => {
              event.preventDefault();
              openMenu(change, group, event.currentTarget, event.clientX, event.clientY);
            }}
            onKeyDown={event => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              openMenu(change, group, event.currentTarget, bounds.left, bounds.bottom);
            }}>
            <FileIcon path={change.path} /><span className="file-name"><strong>{filename(change.path)}</strong>
              {directory && <small>{directory}</small>}</span>
            <span className={'file-status status-' + (change.area === 'conflict' ? 'conflict' : change.status[0])}
              aria-label={{ A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', '?': 'Untracked', '=': 'Unchanged' }[change.status[0]] ?? change.status}>
              {change.area === 'conflict' ? '!' : change.status[0]}</span>
          </button>;
        }}</Windowed>
      </section> : null;
    })}
    {menu && menuChange && actionsAvailable && <FileMenu position={menu} area={menuChange.area}
      discardLabel={discardLabel} onClose={closeMenu} onAction={onAction} />}
  </div>;
}

export function useFileSelection() {
  const [fileSelection, setFileSelection] = useState<FileSelection>(() => ({ keys: new Set(), version: 0 }));
  const movedFiles = useRef<{ repo: string; version: number; paths: string[]; staged: boolean }>(undefined);
  function selectFile(item: Change, group: Change[], toggle?: boolean, extend?: boolean) {
    const key = fileKey(item);
    setFileSelection(selection => {
      const groupKeys = group.map(fileKey);
      const anchorIndex = selection.anchor === undefined ? -1 : groupKeys.indexOf(selection.anchor);
      const prior = groupKeys.filter(groupKey => selection.keys.has(groupKey));
      const next = { keys: new Set([key]), current: key, anchor: key, version: selection.version + 1 };
      if (item.area === 'conflict') return next;
      if (extend && anchorIndex >= 0) {
        const index = groupKeys.indexOf(key);
        next.keys = new Set(groupKeys.slice(Math.min(index, anchorIndex), Math.max(index, anchorIndex) + 1));
        next.anchor = groupKeys[anchorIndex];
      } else if (toggle) {
        next.keys = new Set(prior);
        if (next.keys.delete(key)) next.current = next.keys.values().next().value ?? key;
        else next.keys.add(key);
      }
      return next;
    });
  }

  /** Apply a refresh. `known` is the pending move from when its read began; a newer move may be missing from `changes`. */
  function reconcile(id: string, changes: Change[], known: typeof movedFiles.current) {
    const move = movedFiles.current?.repo === id ? movedFiles.current : undefined;
    const destinations = new Map(move && changes.filter(item => move.staged ? item.area === 'staged'
      : isWorktreeFile(item.area)).map(item => [item.path, fileKey(item)]));
    const moved = move?.paths.flatMap(path => destinations.get(path) ?? []) ?? [];
    const complete = moved.length === move?.paths.length;
    const outdated = !complete && move !== known;
    if (move && !outdated) movedFiles.current = undefined;
    setFileSelection(selection => {
      if (move?.version === selection.version) {
        // The refresh that follows every action will move the selection.
        if (outdated) return selection;
        return complete ? { keys: new Set(moved), anchor: moved[0], current: moved[0], version: selection.version }
          : { keys: new Set(), version: selection.version };
      }
      if (!selection.keys.size && !selection.current) return selection;
      const keys = new Set(changes.map(fileKey));
      const remaining = new Set([...selection.keys].filter(key => keys.has(key)));
      const current = selection.current && keys.has(selection.current) ? selection.current : remaining.values().next().value;
      if (remaining.size === selection.keys.size && current === selection.current) return selection;
      const anchor = selection.anchor && keys.has(selection.anchor) ? selection.anchor : current;
      return { ...selection, keys: remaining, current, anchor };
    });
  }
  return { fileSelection, setFileSelection, movedFiles, selectFile, reconcile };
}
