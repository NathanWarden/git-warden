import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FolderGit2 } from 'lucide-react';
import type { Snapshot, WorktreeEntry } from '../shared';

const counts = new Map<string, number>();
type Row = WorktreeEntry & { count?: number; failed?: boolean };

export function WorktreeMenu({ active, name, busy, choose }: {
  active: Snapshot; name: string; busy: boolean; choose: (path: string) => void;
}) {
  const { id, path, common } = active.repo;
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const currentCount = new Set(active.changes.map(change => change.path)).size;
  useEffect(() => { counts.set(JSON.stringify([common, path]), currentCount); }, [common, path, currentCount]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    function dismiss(event: Event) {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    setError('');
    void window.warden.worktrees(id).then(entries => {
      if (cancelled) return;
      setRows(entries);
      const queue = entries.filter(entry => !entry.state && entry.path !== path);
      async function load() {
        while (!cancelled && queue.length) {
          const entry = queue.shift()!;
          const count = await window.warden.changeCount(id, entry.path).catch(() => undefined);
          if (cancelled) return;
          if (count !== undefined) counts.set(JSON.stringify([common, entry.path]), count);
          setRows(items => items.map(item => item.path === entry.path ? { ...item, count, failed: count === undefined } : item));
        }
      }
      // Bound concurrent Git processes even for repositories with many worktrees.
      for (let worker = 0; worker < 2; worker++) void load();
    }, failure => { if (!cancelled) setError(failure.message); });
    return () => {
      cancelled = true;
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open, id, path, common]);

  return <details className="menu worktrees" ref={menu} onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) setRows([]);
  }}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }
    }}>
    <summary className="branch-context" aria-label="Switch worktree" title={'Switch worktree · ' + path}>
      <FolderGit2 size={18} /><div><strong>{name}</strong><small dir="rtl"><bdi>{path}</bdi></small></div><ChevronDown size={14} />
    </summary>
    {open && <div className="popover" aria-label="Worktrees">
      <strong>Worktrees</strong>
      {!rows.length && <p>{error || 'Loading worktrees…'}</p>}
      {rows.map(row => {
        const selected = path === row.path;
        const count = selected ? currentCount : row.count ?? counts.get(JSON.stringify([common, row.path]));
        const status = row.state === 'missing' ? 'Unavailable' : row.state === 'untrusted' ? 'Trust required'
          : row.failed ? 'Unknown' : count === undefined ? 'Checking…'
          : (count ? count + (count === 1 ? ' change' : ' changes') : 'Clean') + (!selected && row.count === undefined ? ' …' : '');
        return <button key={row.path} aria-current={selected} disabled={busy || row.state === 'missing'} title={row.path}
          onClick={() => {
            setRows([]);
            menu.current!.open = false;
            menu.current!.querySelector('summary')?.focus();
            if (!selected) choose(row.path);
          }}>
          <span>{selected && <Check size={16} />}</span>
          <span><strong>{row.branch}</strong><small dir="rtl"><bdi>{row.path}</bdi></small></span>
          <span>{status}</span>
        </button>;
      })}
    </div>}
  </details>;
}
