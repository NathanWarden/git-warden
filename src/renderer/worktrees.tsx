import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FolderGit2, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import type { Snapshot, WorktreeEntry, NewWorktree, Removal } from '../shared';

const counts = new Map<string, number>();
type Row = WorktreeEntry & { count?: number; failed?: boolean };

export function WorktreeMenu({ active, name, busy, choose, create, remove }: {
  create: (entries: WorktreeEntry[]) => void; remove: (path: string) => void;
  active: Snapshot; name: string; busy: boolean; choose: (path: string) => void;
}) {
  const { id, path, common } = active.repo;
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [actions, setActions] = useState<string>();
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const matches = rows.filter(row => row.branch.toLowerCase().includes(search) || row.path.toLowerCase().includes(search));
  function close() {
    setActions(undefined);
    setRows([]);
    menu.current!.open = false;
    menu.current!.querySelector('summary')?.focus();
  }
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
    if (!event.currentTarget.open) { setRows([]); setActions(undefined); setQuery(''); }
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
      <header><strong>Worktrees</strong>
        <button className="small" disabled={busy || !rows.length} onClick={() => { close(); create(rows); }}>
          <Plus size={15} /> Create worktree</button>
      </header>
      <input type="search" aria-label="Filter worktrees" placeholder="Filter by branch or folder" autoFocus
        value={query} onChange={event => { setQuery(event.target.value); setActions(undefined); }} />
      <div className="tree-rows">
        {!matches.length && <p>{rows.length ? `No worktrees match “${query.trim()}”` : error || 'Loading worktrees…'}</p>}
        {matches.map(row => {
          const selected = path === row.path;
          const count = selected ? currentCount : row.count ?? counts.get(JSON.stringify([common, row.path]));
          const status = row.state === 'missing' ? 'Unavailable' : row.state === 'untrusted' ? 'Trust required'
            : row.failed ? 'Unknown' : count === undefined ? 'Checking…'
            : (count ? count + (count === 1 ? ' change' : ' changes') : 'Clean') + (!selected && row.count === undefined ? ' …' : '');
          const blocked = row.locked ? 'Unlock this worktree in Git first.' : row.state === 'missing' ? 'Worktree unavailable.'
            : row.state === 'untrusted' ? 'Open and trust this worktree first.' : '';
          return <div key={row.path} className="tree-item">
            <button className="tree-choice" aria-current={selected} disabled={busy || row.state === 'missing'} title={row.path}
              onClick={() => {
                close();
                if (!selected) choose(row.path);
              }}>
              <span>{selected && <Check size={16} />}</span>
              <span><strong dir="rtl"><bdi>{row.branch}</bdi></strong><small dir="rtl"><bdi>{row.path}</bdi></small></span>
              <span>{status}</span>
            </button>
            {!row.main && <button className="tree-more icon" aria-label={'Actions for ' + row.branch}
              aria-expanded={actions === row.path} disabled={busy}
              onClick={() => setActions(actions === row.path ? undefined : row.path)}><MoreHorizontal size={17} /></button>}
            {actions === row.path && <div className="tree-actions">
              <button className="danger" disabled={busy || !!blocked} onClick={() => {
                close();
                remove(row.path);
              }}><Trash2 size={15} /> Remove worktree</button>
              {blocked && <small>{blocked}</small>}
            </div>}
          </div>;
        })}
      </div>
    </div>}
  </details>;
}

export function forgetCount(common: string, path: string) {
  counts.delete(JSON.stringify([common, path]));
}

export function CreateWorktree({ active, entries, cancel, submit, busy, error }: {
  active: Snapshot; entries: WorktreeEntry[]; cancel: () => void; busy: boolean; error: string;
  submit: (input: NewWorktree, switchAfter: boolean) => void;
}) {
  const available = active.branches.filter(branch => !entries.some(entry => entry.branch === branch));
  const [existing, setExisting] = useState(false);
  const [name, setName] = useState('');
  const [selection, setLocal] = useState<string>();
  const local = selection ?? available[0];
  const [start, setStart] = useState('HEAD');
  const [custom, setCustom] = useState<string>();
  const [switchAfter, setSwitchAfter] = useState(true);
  const branch = existing ? local ?? '' : name.trim();
  const base = entries.find(entry => entry.main)?.path ?? active.repo.path;
  const suggestion = base + '-' + (branch || 'worktree').replace(/[\\/:*?"<>|]+/g, '-');
  const path = custom ?? suggestion;
  return <form onSubmit={event => {
    event.preventDefault();
    submit({ path, branch, start: existing ? undefined : start }, switchAfter);
  }}>
    <fieldset disabled={busy} className="tree-form">
      <div className="segmented">
        <button type="button" aria-pressed={!existing} onClick={() => setExisting(false)}>New branch</button>
        <button type="button" aria-pressed={existing} onClick={() => setExisting(true)}>Existing branch</button>
      </div>
      {existing ? available.length ? <label>Local branch<select value={local} onChange={event => setLocal(event.target.value)}>
        {available.map(ref => <option key={ref}>{ref}</option>)}</select></label> :
        <p>No local branches are available. Create a new branch instead.</p> : <>
        <label>Branch name<input autoFocus required placeholder="feature/new" value={name} onChange={event => setName(event.target.value)} /></label>
        <label>Start from<select value={start} onChange={event => setStart(event.target.value)}>
          <option value="HEAD">Current commit · {active.branch}</option>
          {active.refs.map(ref => <option value={ref} key={ref}>{ref.replace(/^refs\/(heads|remotes|tags)\//, '')}</option>)}
        </select></label>
      </>}
      <label htmlFor="tree-folder">Worktree folder</label>
      <div className="tree-folder">
        <input id="tree-folder" required value={path} onChange={event => setCustom(event.target.value)} />
        <button type="button" onClick={async () => {
          const chosen = await window.warden.directory();
          if (chosen) setCustom(chosen);
        }}>Browse…</button>
      </div>
      <small>Choose a new or empty folder. Git Warden will trust the worktree it creates.</small>
      <label className="check"><input type="checkbox" checked={switchAfter}
        onChange={event => setSwitchAfter(event.target.checked)} /> Switch to new worktree after creation</label>
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions"><button type="button" onClick={cancel}>Cancel</button>
        <button className="primary" disabled={!branch || !path.trim() || (existing && !available.includes(branch))}>Create worktree</button></div>
    </fieldset>
  </form>;
}

export function RemoveWorktree({ preview, current, drafts, cancel, submit }: {
  preview: Removal; current: string; drafts: string[]; cancel: () => void; submit: (deleteBranch: boolean) => void;
}) {
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  return <div className="tree-form">
    <p>Delete the worktree folder for <strong>{preview.branch}</strong>?</p>
    <code>{preview.path}</code>
    {current === preview.path && <p>Git Warden will first switch to {preview.mainPath}.</p>}
    {!!drafts.length && <p role="alert">Removal will discard {drafts.join(' and ')}.</p>}
    {!!preview.ignored.length && <>
      <p role="alert">This will also delete ignored files and folders.</p>
      <pre>{preview.ignored.slice(0, 6).join('\n')}{preview.ignored.length > 6 ? '\n…' : ''}</pre>
      <label className="check"><input type="checkbox" checked={acknowledged}
        onChange={event => setAcknowledged(event.target.checked)} /> I understand these ignored files will be deleted</label>
    </>}
    {!preview.detached && <>
      <label className="check"><input type="checkbox" checked={deleteBranch} disabled={!preview.merged}
        onChange={event => setDeleteBranch(event.target.checked)} /> Also delete branch {preview.branch}</label>
      {!preview.merged && <small>Branch deletion requires a verified merge into the main worktree’s current commit.</small>}
    </>}
    <div className="modal-actions"><button autoFocus onClick={cancel}>Cancel</button>
      <button className="danger" disabled={!!preview.ignored.length && !acknowledged}
        onClick={() => submit(deleteBranch)}>Remove worktree</button></div>
  </div>;
}
