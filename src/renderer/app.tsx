import { coordinateRefresh, RecentViews } from './refresh';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  Archive, ArrowDown, ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleHelp,
  CloudDownload, FileDiff, FolderGit2, FolderOpen, GitBranch, GitCommitHorizontal, GitCompareArrows, GitFork, GitMerge,
  History, Layers3, Plus, Radar, RefreshCw, Search, Settings2, Sparkles, Tag, TriangleAlert, X,
} from 'lucide-react';
import type {
  Action, ActionName, AgentAction, AgentCatalog, AgentInputs, AgentResult, BlastLevel, BlastTarget, Change, Comparison, Commit, Hunk, CommitTags, TagStatus, HistorySearch, Confirmation, Conflict, Credentials, Diff, Review, Settings, Snapshot, Theme, Version, Warden, WorktreeEntry, NewWorktree, Removal,
} from '../shared';
import type { ImageView } from './review';
import { ConflictPane, Empty, FileIcon, filename, ImageModeProvider, ReviewPane, useTextMode } from './review';
import { CreateWorktree, RemoveWorktree, WorktreeMenu, forgetCount } from './worktrees';
import { RefList } from './refs';
import { RemoteButton } from './remotes';
import { RepositoryTabs } from './tabs';
import { Modal } from './modal';
import { IgnoreDialog } from './ignore';
import { AgentBar, AgentButtons, AgentMenu, AgentStatus, conflictInputs, editsFiles, hunkInputs } from './agent';
import type { AgentRunView } from './agent';
import { blastLevels, BlastPanel, ReviewTabs } from './blast';
import type { BlastChoice, BlastState } from './blast';
import { closedFind, FindBar, HighlightProvider, Marked } from './find';
import type { FindState } from './find';
import { compile, conflictSegments, diffSegments, findMatches } from '../search';
import type { Segment } from '../search';
import type { RepositoryTab } from './tabs';
import { HistoryDiff, useHistoryDiff } from './history-diff';
import type { HistoryNavigation, ReadingPosition } from './history-diff';
import './style.css';

declare global { interface Window { warden: Warden } }
const api = window.warden;
const initialSettings: Settings = { recent: [], theme: 'dark' };
const areaNames = { conflict: 'Conflicts', staged: 'Staged', unstaged: 'Unstaged', untracked: 'Untracked', history: 'Changed files' } as const;
const fileKey = (change: Pick<Change, 'area' | 'path'>) => JSON.stringify([change.area, change.path]);
const message = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(error);
type Mode = 'changes' | 'history';
type OpenMode = 'open' | 'init' | 'clone';
type FileAction = 'stage' | 'unstage' | 'discard' | 'ignore';
const isWorktreeFile = (area: Change['area']) => area === 'unstaged' || area === 'untracked';
interface FileSelection { keys: Set<string>; current?: string; anchor?: string; version: number }
interface FileMenuPosition { key: string; trigger: HTMLButtonElement; x: number; y: number }
interface TabSession { tabs: RepositoryTab[]; activePath: string | null }

interface Field { label: string; options?: { name: string; value: string }[]; value?: string; optional?: boolean }
interface Form { title: string; fields: Field[]; submit: (values: string[]) => void | Promise<void>; button?: string }
const versionOrder = new Intl.Collator(undefined, { numeric: true });
const newestVersionFirst = (a: string, b: string) => versionOrder.compare(b, a);
const choices = (values: string[]) => values.map(value => ({ name: value.replace(/^refs\/(?:heads|tags|remotes)\//, ''), value }));

function sameAudioSide(previous: Version, next: Version) {
  if (previous.kind === 'audio' && next.kind === 'audio') return previous.hash === next.hash && previous.mime === next.mime;
  return previous.kind === next.kind && previous.size === next.size;
}

function ConfirmationModal({ prompt, finish }: { prompt: Confirmation; finish: (approved: boolean) => void }) {
  const defaultButton = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  return <Modal title={prompt.title} onCancel={() => finish(false)} initialFocus={defaultButton} descriptionId={descriptionId}>
    <p className="confirmation-detail" id={descriptionId}>{prompt.detail}</p>
    <div className="modal-actions">
      <button ref={prompt.enterConfirms ? undefined : defaultButton} onClick={() => finish(false)}>Cancel</button>
      <button className="primary" ref={prompt.enterConfirms ? defaultButton : undefined} onClick={() => finish(true)}>{prompt.button}</button>
    </div>
  </Modal>;
}

function TagEditor({ active, commit, busy, error, run, close }: {
  active: Snapshot; commit: string; busy: boolean; error: string;
  run: (action: Action, after?: (result: string | void) => void) => Promise<void>; close: () => void;
}) {
  const [data, setData] = useState<CommitTags>();
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [rename, setRename] = useState<{ ref: string; object: string; name: string }>();
  const [selection, setSelection] = useState('');
  const source = data?.sources.find(tag => tag.ref + ':' + tag.object === selection && !tag.signed);
  const [remote, setRemote] = useState(active.pushTarget?.remote ?? active.remotes[0]?.name ?? '');
  const [notice, setNotice] = useState('');
  const target = active.remotes.find(item => item.name === remote);
  const destination = target?.name ?? '';
  const [refreshCount, setRefreshCount] = useState(0);
  const [statuses, setStatuses] = useState<Record<string, TagStatus> | null>();
  const refreshStatus = () => setRefreshCount(count => count + 1);
  useEffect(() => {
    let cancelled = false;
    void api.commitTags(active.repo.id, commit).then(result => {
      if (cancelled) return;
      // File watchers refresh the snapshot even when the tags haven't changed.
      setData(previous => JSON.stringify(previous) === JSON.stringify(result) ? previous : result);
      setLoadError('');
    }, failure => {
      if (!cancelled) { setData(undefined); setLoadError(message(failure)); }
    });
    return () => { cancelled = true; };
  }, [active, commit]);

  useEffect(() => {
    let cancelled = false;
    setStatuses(undefined);
    if (destination && data?.tags.length) {
      void api.tagStatus(active.repo.id, destination, data.tags).then(result => {
        if (!cancelled) setStatuses(result);
      }, () => { if (!cancelled) setStatuses(null); });
    }
    return () => { cancelled = true; };
  }, [active.repo.id, destination, target?.push, data, refreshCount]);

  function create(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    void run({ name: 'tag', value: name, secondary: commit }, () => {
      setName('');
      setNotice('Created ' + name + ' locally.');
    });
  }

  function move(event: FormEvent) {
    event.preventDefault();
    if (!source) return;
    setNotice('');
    void run({ name: 'moveTag', value: source.ref, secondary: commit,
      expectedTag: { object: source.object, commit: source.commit } }, () => {
      setSelection('');
      setNotice('Moved ' + source.ref.slice(10) + ' here locally.');
    });
  }

  return <Modal title="Edit Tags" onCancel={close}>
    <div className="tag-editor">
      <p><code>{commit.slice(0, 12)}</code> {data?.subject}</p>
      <form onSubmit={create}>
        <label>New tag<input autoFocus placeholder="Enter tag name" value={name} disabled={busy}
          onChange={event => setName(event.target.value)} /></label>
        <button className="primary" disabled={busy || !data || !name.trim()}>Create</button>
      </form>
      <form onSubmit={move} className="move-tag">
        <label>Move existing tag<select disabled={busy || !data?.sources.length} value={source ? selection : ''}
          onChange={event => setSelection(event.target.value)}>
          <option value="">{data?.sources.length ? 'Choose a tag' : 'No tags on other commits'}</option>
          {data?.sources.map(tag => <option key={tag.ref} value={tag.ref + ':' + tag.object} disabled={tag.signed}>
            {tag.ref.slice(10)} · {tag.commit.slice(0, 12)}{tag.signed ? ' (signed, cannot move)' : ''}
          </option>)}
        </select></label>
        <button disabled={busy || !source}>Move here</button>
      </form>
      <label>Remote<select className="tag-remote" disabled={busy || !active.remotes.length} value={destination}
        onChange={event => { setRemote(event.target.value); setNotice(''); setStatuses(undefined); }}>
        {!destination && <option value="">{active.remotes.length ? 'Choose a remote' : 'No remotes configured'}</option>}
        {active.remotes.map(item => <option key={item.name}>{item.name}</option>)}
      </select></label>
      <div className="tag-heading">
        <h3>Tags on this commit</h3>
        {destination && !!data?.tags.length && <button className="icon" aria-label="Refresh tag status"
          title="Refresh tag status" disabled={busy} onClick={refreshStatus}><RefreshCw size={15} /></button>}
      </div>
      {destination && statuses === null && <p className="muted">Could not check {destination}. Check your connection or access and refresh.</p>}
      {!data && !loadError && <p className="muted">Loading tags…</p>}
      {data && !data.tags.length && <p className="muted">No local tags on this commit.</p>}
      <div className="manage-list">{data?.tags.map(({ ref, object }) => {
        const label = ref.slice('refs/tags/'.length);
        const expectedTag = { commit, object };
        const status = !destination ? 'No remote selected' : statuses === null ? 'Unknown' : statuses?.[ref] ?? 'Checking…';
        if (rename?.ref === ref && rename.object === object) {
          const taken = active.refs.includes('refs/tags/' + rename.name) && rename.name !== label;
          return <form className="rename-tag" key={ref} onSubmit={event => {
            event.preventDefault();
            setNotice('');
            void run({ name: 'renameTag', value: ref, secondary: rename.name, expectedTag }, () => {
              setRename(undefined);
              setNotice(`Renamed ${label} to ${rename.name} locally. Remote tags are unchanged.`);
            });
          }}>
            <label>Rename {label} locally
              <input autoFocus value={rename.name} disabled={busy} onFocus={event => event.target.select()}
                onChange={event => setRename({ ...rename, name: event.target.value })}
                onKeyDown={event => {
                  if (event.key === 'Escape') { event.preventDefault(); setRename(undefined); }
                }} />
            </label>
            <button className="primary" disabled={busy || taken || !rename.name.trim() || rename.name === label}>Rename</button>
            <button type="button" disabled={busy} onClick={() => setRename(undefined)}>Cancel</button>
            <small>{taken ? 'A local tag already uses this name.' : 'Published tags keep their current names.'}</small>
          </form>;
        }
        return <div key={ref}>
          <span>{label}<small className="tag-status" data-status={status}>{status}</small></span>
          {status === 'Different on remote' ? <button disabled={busy} onClick={() => {
            setNotice('');
            void run({ name: 'updateRemoteTag', value: ref, secondary: destination, expectedTag },
              result => setNotice(result || '')).then(refreshStatus);
          }}>Update remote tag</button> : <button disabled={busy || !destination} onClick={() => {
            setNotice('');
            void run({ name: 'pushTag', value: ref, secondary: destination, expectedTag },
              () => setNotice('Pushed ' + label + ' to ' + destination + '.')).then(refreshStatus);
          }}>Push tag</button>}
          <button disabled={busy} onClick={() => {
            setNotice('');
            setRename({ ref, object, name: label });
          }}>Rename</button>
          <button className="danger" disabled={busy} onClick={() => {
            setNotice('');
            void run({ name: 'deleteTag', value: ref, expectedTag }, () => setNotice('Deleted ' + label + ' locally.'));
          }}>Delete locally</button>
          <button className="danger" disabled={busy || !destination || status === 'Checking…' || status === 'Not pushed'}
            onClick={() => {
              setNotice('');
              void run({ name: 'deleteRemoteTag', value: ref, secondary: destination, expectedTag },
                result => setNotice(result || '')).then(refreshStatus);
            }}>Delete from remote</button>
        </div>;
      })}</div>
      {error || loadError ? <p role="alert">{error || loadError}</p> :
        <p role="status" className="muted">{busy ? 'Running Git…' : notice}</p>}
      <div className="modal-actions"><button onClick={close}>Close</button></div>
    </div>
  </Modal>;
}

function FormModal({ form, close }: { form: Form; close: () => void }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    close();
    void form.submit(form.fields.map((_item, index) => String(data.get('field' + index) ?? '')));
  }
  return <Modal title={form.title} onCancel={close}>
    <form onSubmit={submit}>
      {form.fields.map((field, index) => <label key={index}>{field.label}
        {field.options ? <select name={'field' + index} required={!field.optional} defaultValue={field.value}>
          {field.options.map(item => <option key={item.value} value={item.value}>{item.name}</option>)}
        </select> : <input name={'field' + index} required={!field.optional} defaultValue={field.value} autoFocus={index === 0} />}
      </label>)}
      <div className="modal-actions"><button type="button" onClick={close}>Cancel</button><button className="primary">{form.button ?? 'Continue'}</button></div>
    </form>
  </Modal>;
}

function CredentialModal({ prompt, finish }: { prompt: Credentials; finish: (answer?: string) => void }) {
  return <Modal title="Git authentication" onCancel={() => finish()}>
    <form onSubmit={event => { event.preventDefault(); finish(String(new FormData(event.currentTarget).get('answer') ?? '')); }}>
      <label>{prompt.prompt}<input name="answer" type={prompt.secret ? 'password' : 'text'} autoComplete="off" autoFocus /></label>
      <div className="modal-actions"><button type="button" onClick={() => finish()}>Cancel</button><button className="primary">Submit</button></div>
    </form>
  </Modal>;
}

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

function FileList({ changes, current, selection, actionsAvailable, onSelect, onAction }: {
  changes: Change[]; current?: string; selection: Set<string>; actionsAvailable: boolean;
  onSelect: (change: Change, group: Change[], toggle?: boolean, extend?: boolean) => void;
  onAction: (action: FileAction) => void;
}) {
  const [menu, setMenu] = useState<FileMenuPosition>();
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
  return <div className="file-list">
    {(Object.keys(areaNames) as Change['area'][]).map(area => {
      const files = changes.filter(change => change.area === area);
      const group = isWorktreeFile(area) ? worktreeFiles : files;
      return files.length ? <section key={area}>
        <h3>{areaNames[area]} <span>{files.length}</span></h3>
        {files.map(change => {
          const key = fileKey(change);
          const directory = change.path.includes('/') ? change.path.slice(0, change.path.lastIndexOf('/')) : '';
          return <button key={key} className="file-row" aria-current={key === current ? 'true' : undefined}
            aria-pressed={selection.has(key)} aria-haspopup={change.area !== 'conflict' ? 'menu' : undefined}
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
              aria-label={{ A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', '?': 'Untracked' }[change.status[0]] ?? change.status}>
              {change.area === 'conflict' ? '!' : change.status[0]}</span>
          </button>;
        })}
      </section> : null;
    })}
    {menu && menuChange && actionsAvailable && <FileMenu position={menu} area={menuChange.area}
      discardLabel={discardLabel} onClose={closeMenu} onAction={onAction} />}
  </div>;
}

const laneColors = ['#a293ff', '#56d2a4', '#e6ae69', '#76adf0', '#e792b5', '#7bcbdb'];
function Graph({ commit }: { commit: Commit }) {
  const gap = 12;
  const offset = (index: number) => 8 + index * gap;
  const width = offset(Math.min(10, Math.max(1, commit.from.length, commit.to.length)));
  const color = (index: number) => laneColors[index % laneColors.length];
  return <svg className="graph" width={width} height="44" aria-hidden="true">
    {commit.from.slice(0, 10).map((ref, index) => {
      const next = commit.to.indexOf(ref);
      if (ref === commit.id) return <path key={ref} d={'M' + offset(index) + ' 0 V22'} stroke={color(index)} />;
      return next < 0 ? null : <path key={ref} d={'M' + offset(index) + ' 0 V14 Q' + offset(index) + ' 23 ' + offset(next) + ' 31 V44'} stroke={color(index)} fill="none" />;
    })}
    {commit.parents.map(ref => {
      const next = commit.to.indexOf(ref);
      return next < 0 ? null : <path key={ref} d={'M' + offset(commit.lane) + ' 22 Q' + offset(next) + ' 28 ' + offset(next) + ' 38 V44'} stroke={color(next)} fill="none" />;
    })}
    <circle cx={offset(commit.lane)} cy="22" r="4" fill={color(commit.lane)} />
  </svg>;
}

type SearchMode = 'loaded' | HistorySearch['kind'];
const historyDate = new Intl.DateTimeFormat();
const searchModes: Record<SearchMode, [label: string, placeholder: string]> = {
  loaded: ['Commits', 'Search loaded commits'],
  message: ['Messages', 'Search commit messages in Git'],
  author: ['Authors', 'Search author names and emails in Git'],
  changes: ['Diff', 'Search text that commits added or removed'],
};

function HistoryList({ commits, selected, select, path, clear, count, more, busy, query, setQuery, searchMode, setSearchMode }: {
  query: string; setQuery: (value: string) => void; searchMode: SearchMode; setSearchMode: (value: SearchMode) => void;
  commits: Commit[]; selected?: string; select: (commit: Commit) => void; path?: string;
  clear: () => void; count: number; more: () => void; busy: boolean;
}) {
  const visible = searchMode !== 'loaded' ? commits : commits.filter(commit => [commit.id, commit.author, commit.subject, commit.refs]
    .some(term => term.toLowerCase().includes(query.trim().toLowerCase())));
  const [label, placeholder] = searchModes[searchMode];
  return <>
    <div className="history-search">
      <label className="search-box"><Search size={15} /><input aria-label={placeholder} placeholder={placeholder} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <select aria-label="Search history in" title={'Searching ' + label.toLowerCase()} value={searchMode}
        onChange={event => setSearchMode(event.target.value as SearchMode)}>
        {(Object.keys(searchModes) as SearchMode[]).map(mode => <option key={mode} value={mode}>{searchModes[mode][0]}</option>)}
      </select>
    </div>
    {path && <button className="file-filter" onClick={clear} title="Clear file history filter">{path} <X size={14} /></button>}
    <div className="history-list">
      {visible.map(commit => <button className="commit-row" key={commit.id} aria-current={commit.id === selected ? 'true' : undefined}
        onClick={() => select(commit)}>
        {!query && <Graph commit={commit} />}<span className="commit-item">
          <strong>{commit.subject || '(no subject)'}</strong>
          <small>{commit.id.slice(0, 7)} · {historyDate.format(new Date(commit.date))} · {commit.author}</small>
          {commit.refs && <span className="commit-refs" title={commit.refs}>{commit.refs}</span>}
        </span>
      </button>)}
      {!visible.length && <p className="sidebar-empty">{busy ? searchMode !== 'loaded' && query.trim() ? 'Searching history…' : 'Loading commits…' : 'No commits found'}</p>}
      {commits.length === count && count < 1000 && <button className="load-more" onClick={more}>Load more commits</button>}
    </div>
  </>;
}

function Welcome({ settings, open, pick, busy }: {
  settings: Settings; open: (mode: OpenMode, path?: string) => void; pick: () => void; busy: boolean;
}) {
  return <main className="welcome">
    <div className="welcome-layout">
      <section className="welcome-main">
        <div className="welcome-mark"><GitFork size={31} strokeWidth={1.7} /></div>
        <h1>Git Warden</h1><p>Review changes in code and images, then commit with confidence.</p>
        <div className="welcome-actions">
          <button className="primary" disabled={busy} onClick={() => open('open')}><FolderOpen size={17} /> Open repository</button>
          <button disabled={busy} onClick={() => open('clone')}><CloudDownload size={17} /> Clone</button>
          <button disabled={busy} onClick={() => open('init')}><Plus size={17} /> Initialize</button>
        </div>
      </section>
      <section className="recent"><h2>Recent repositories</h2>
        {settings.recent.length ? settings.recent.map(path => <button key={path} disabled={busy} onClick={() => open('open', path)}>
          <FolderGit2 size={18} /><span><strong>{path.split(/[\\/]/).at(-1)}</strong><small>{path}</small></span><ArrowUpRight size={15} />
        </button>) : <p>Repositories you open will appear here.</p>}
      </section>
      <div className="welcome-footer"><GitBranch size={15} /><span>Uses your installed Git</span><button onClick={pick}>Git settings <ArrowUpRight size={13} /></button></div>
    </div>
  </main>;
}

/** Closes open toolbar menus when the pointer or focus moves outside them, or on Escape. */
function useMenuDismissal() {
  useEffect(() => {
    function dismiss(event: Event) {
      for (const menu of document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')) {
        if (!menu.contains(event.target as Node)) menu.open = false;
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      const menu = (event.target as HTMLElement).closest?.<HTMLDetailsElement>('details.menu[open]');
      if (!menu) return;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, []);
}

function App() {
  useMenuDismissal();
  const [settings, setSettings] = useState(initialSettings);
  const [session, setSession] = useState<TabSession>({ tabs: [], activePath: null });
  const sessionRef = useRef(session);
  const [sessionReady, setSessionReady] = useState(false);
  const current = session.tabs.find(tab => tab.path === session.activePath);
  const repo = current?.repository?.id;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [mode, setMode] = useState<Mode>('changes');
  const [selected, setSelected] = useState<string>();
  const [fileSelection, setFileSelection] = useState<FileSelection>(() => ({ keys: new Set(), version: 0 }));
  const [diff, setDiff] = useState<Diff>();
  const [conflict, setConflict] = useState<Conflict>();
  const [diffError, setDiffError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState<Commit[]>([]);
  const [historyPath, setHistoryPath] = useState<string>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(150);
  const [commit, setCommit] = useState<Commit>();
  const [review, setReview] = useState<Review>();
  const [parentChoice, chooseParent] = useState<{ id?: string; index: number }>({ index: 0 });
  const parent = parentChoice.id === commit?.id ? parentChoice.index : 0;
  const setParent = (index: number) => chooseParent({ id: commit?.id, index });
  const [comparison, setComparison] = useState<[string, string]>();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState<Form>();
  const [creating, setCreating] = useState<WorktreeEntry[]>();
  const [creationError, setCreationError] = useState('');
  const [removal, setRemoval] = useState<{ preview: Removal; drafts: string[] }>();
  const [showSettings, setShowSettings] = useState(false);
  const [showRemotes, setShowRemotes] = useState(false);
  const [tagCommit, setTagCommit] = useState<string>();
  const [showStashes, setShowStashes] = useState(false);
  const [ignoring, setIgnoring] = useState<Change[]>();
  const [prompts, setPrompts] = useState<Credentials[]>([]);
  const [confirmations, setConfirmations] = useState<Confirmation[]>([]);
  const [agentCatalog, setAgentCatalog] = useState<AgentCatalog>();
  const [agentRuns, setAgentRuns] = useState<Record<string, AgentRunView>>({});
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [amend, setAmend] = useState(false);
  const [query, setQuery] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('loaded');
  const [historyQuery, setHistoryQuery] = useState('');
  const [find, setFind] = useState<FindState>(closedFind);
  const [findQuery, setFindQuery] = useState('');
  const [findActive, setFindActive] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const findJump = useRef(false);
  const [findStep, setFindStep] = useState(0);
  const navigation = useRef<HistoryNavigation>(null);
  const reading = useRef(new RecentViews<ReadingPosition>());
  const imageViews = useRef(new RecentViews<ImageView>());
  const [textMode, setTextMode] = useTextMode();
  const [showDescription, setShowDescription] = useDescriptionToggle();
  const identity = repo && JSON.stringify([repo, current?.repository?.identity]);
  const draftKey = identity && 'commit:' + identity;
  const [conflictDrafts, setConflictDrafts] = useState(new Map<string, { original: Conflict; text: string }>());
  const positions = useRef(new RecentViews<[number, number]>());
  const view = { mode, selected, fileSelection, historyPath, historyLimit, commit, parent, comparison, query, searchMode, find, amend, head: snapshot?.head };
  const views = useRef(new RecentViews<typeof view>());
  const pendingSnapshot = useRef<Snapshot>(undefined);
  const request = useRef(0);
  const running = useRef(false);
  const movedFiles = useRef<{ repo: string; version: number; paths: string[]; staged: boolean }>(undefined);
  const latestRepo = useRef<string | undefined>(undefined);
  latestRepo.current = repo;
  const draftNow = useRef({ summary, body });
  draftNow.current = { summary, body };

  useLayoutEffect(() => {
    const saved = identity ? views.current.get(identity) : undefined;
    setMode(saved?.mode ?? 'changes');
    setSelected(saved?.selected);
    setFileSelection(saved?.fileSelection ?? { keys: new Set(), version: 0 });
    setHistoryPath(saved?.historyPath);
    setHistoryLimit(saved?.historyLimit ?? 150);
    setHistory([]);
    setCommit(saved?.commit);
    chooseParent({ id: saved?.commit?.id, index: saved?.parent ?? 0 });
    setComparison(saved?.comparison);
    setQuery(saved?.query ?? '');
    setSearchMode(saved?.searchMode ?? 'loaded');
    setHistoryQuery(saved?.query.trim() ?? '');
    setFind(saved?.find ?? closedFind);
    setFindQuery(saved?.find?.query ?? '');
    setAmend(false);
    setDiff(undefined);
    setConflict(undefined);
    setReview(undefined);
    setSnapshot(undefined);
    setError('');
    movedFiles.current = undefined;
    try {
      const draft = JSON.parse((draftKey && localStorage.getItem(draftKey)) || '{}');
      setSummary(draft.summary ?? '');
      setBody(draft.body ?? '');
    } catch {
      setSummary(''); setBody('');
      setError('Could not load the saved commit draft.');
    }
  }, [identity]);

  function updateDraft(summary: string, body: string) {
    setSummary(summary);
    setBody(body);
    if (!draftKey) return;
    try {
      if (summary || body) localStorage.setItem(draftKey, JSON.stringify({ summary, body }));
      else localStorage.removeItem(draftKey);
    } catch { setError('Could not save the commit draft on this device.'); }
  }

  const refresh = useMemo(() => coordinateRefresh(async (id: string) => {
    if (latestRepo.current !== id) return;
    const serial = ++request.current;
    try {
      const pending = pendingSnapshot.current;
      pendingSnapshot.current = undefined;
      const data = pending?.repo.id === id ? pending : await api.snapshot(id);
      if (serial === request.current && id === latestRepo.current) {
        const move = movedFiles.current;
        if (move?.repo === id) movedFiles.current = undefined;
        setFileSelection(selection => {
          if (move?.repo === id && move.version === selection.version) {
            const destinations = new Map(data.changes.filter(item => move.staged ? item.area === 'staged'
              : isWorktreeFile(item.area)).map(item => [item.path, item]));
            const files = move.paths.map(path => destinations.get(path));
            const first = files[0];
            if (first && files.every(item => item !== undefined)) {
              const key = fileKey(first);
              return { keys: new Set(files.map(item => fileKey(item!))), anchor: key, current: key, version: selection.version };
            }
            return { keys: new Set(), version: selection.version };
          }
          if (!selection.keys.size && !selection.current) return selection;
          const keys = new Set(data.changes.map(fileKey));
          const remaining = new Set([...selection.keys].filter(key => keys.has(key)));
          const current = selection.current && keys.has(selection.current) ? selection.current : remaining.values().next().value;
          if (remaining.size === selection.keys.size && current === selection.current) return selection;
          const anchor = selection.anchor && keys.has(selection.anchor) ? selection.anchor : current;
          return { ...selection, keys: remaining, current, anchor };
        });
        const key = JSON.stringify([id, data.repo.identity]);
        const saved = views.current.get(key);
        if (saved) {
          setAmend(saved.amend && saved.head === data.head);
          views.current.delete(key);
        }
        setSnapshot(data);
        setRevision(count => count + 1);
      }
    } catch (failure) {
      if (serial === request.current && id === latestRepo.current) setError(message(failure));
    }
  }), []);

  useEffect(() => {
    void api.settings().then(setSettings, failure => setError(message(failure)));
    const stopRefresh = api.onRefresh(id => {
      const active = latestRepo.current;
      if (active && (!id || id === active)) void refresh(active);
    });
    const stopProgress = api.onProgress(event => setProgress(event.message));
    const stopCredential = api.onCredential(prompt => setPrompts(items => [...items, prompt]));
    const stopConfirmation = api.onConfirmation(prompt => setConfirmations(items => [...items, prompt]));
    return () => { stopRefresh(); stopProgress(); stopCredential(); stopConfirmation(); };
  }, [refresh]);

  const updateSession = useCallback((next: TabSession) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  useEffect(() => {
    let canceled = false;
    function finishRestore(path: string, result: Pick<RepositoryTab, 'repository' | 'error'>) {
      if (canceled) return;
      const latest = sessionRef.current;
      const tab = latest.tabs.find(item => item.path === path);
      if (!tab || tab.repository || tab.error) return;
      // Older workspaces can have a tab for each linked folder. Keep the active one.
      const duplicate = result.repository && latest.tabs.find(item => item.repository?.common === result.repository?.common);
      const remove = duplicate && (tab.path === latest.activePath ? duplicate : tab);
      const tabs = latest.tabs.map(item => item === tab ? { ...item, ...result } : item);
      if (remove) {
        const unused = remove === tab ? result.repository : duplicate?.repository;
        const kept = remove === tab ? duplicate?.repository : result.repository;
        if (unused && unused.id !== kept?.id) void api.close(unused.id);
      }
      updateSession({ ...latest, tabs: tabs.filter(item => item.path !== remove?.path) });
    }
    void api.workspace().then(workspace => {
      if (canceled) return;
      updateSession({
        tabs: workspace.paths.map(path => ({ path, selectedPath: workspace.worktrees?.[path], name: path.split(/[\\/]/).at(-1) || path })),
        activePath: workspace.activePath,
      });
      setSessionReady(true);
      for (const path of workspace.paths) {
        void api.restoreTab(path).then(repository => finishRestore(path, repository ? { repository } :
          { error: 'This repository could not be restored.' }), failure => finishRestore(path, { error: message(failure) }));
      }
    }, failure => {
      if (canceled) return;
      setError(message(failure));
      setSessionReady(true);
    });
    return () => { canceled = true; };
  }, [updateSession]);

  useEffect(() => { document.documentElement.dataset.theme = settings.theme; }, [settings.theme]);
  useEffect(() => { if (repo) void refresh(repo); }, [repo, refresh]);

  const loadAgents = useCallback(() => {
    void api.agentActions().then(setAgentCatalog, failure => setError(message(failure)));
  }, []);
  useEffect(loadAgents, [loadAgents]);
  useEffect(() => api.onAgentEvent(event => setAgentRuns(runs => {
    const run = runs[event.repo];
    if (!run || run.result) return runs;
    const next = event.kind === 'step'
      ? { ...run, steps: [...run.steps, event.text], log: run.log + '▸ ' + event.text + '\n' }
      : { ...run, log: (run.log + event.text).slice(-200_000) };
    return { ...runs, [event.repo]: next };
  })), []);

  const guarded = useCallback(async (operation: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setProgress('');
    try { await operation(); }
    catch (failure) { setError(message(failure)); }
    finally { running.current = false; setBusy(false); setProgress(''); }
  }, []);

  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const active = snapshot?.repo.id === repo ? snapshot : undefined;
  const allChanges = mode === 'history' ? review?.changes ?? [] : active?.changes ?? [];
  const findOptions = { query: findQuery, caseSensitive: find.caseSensitive, regex: find.regex };
  const messageBody = !comparison && review?.message && review.message !== commit?.subject
    ? review.message.split('\n').slice(1).join('\n').trim() : '';
  const historyHeader = mode === 'history' && Boolean(commit || comparison);
  const headerMatches = useMemo(() => {
    const values: Segment[] = [];
    if (historyHeader && !comparison && commit) values.push({ id: 'subject', text: commit.subject || '(no subject)' });
    if (historyHeader && messageBody) values.push({ id: 'message', text: messageBody });
    return findMatches(values, findOptions);
  }, [historyHeader, comparison, commit, messageBody, findQuery, find.caseSensitive, find.regex]);
  const descriptionShown = Boolean(messageBody) && (showDescription || (find.open && headerMatches.segments.has('message')));
  const { source, scan, pending } = useHistoryDiff(repo, mode === 'history' ? review : undefined,
    { ...findOptions, query: find.open ? findQuery : '' }, headerMatches);
  const fileFilter = find.open && find.filterFiles && Boolean(findQuery) && !compile(findOptions).error;
  const searchComparison = mode === 'history' ? review?.comparison : undefined;
  const fileSearchContext = JSON.stringify([repo, mode, searchComparison ?? null]);
  const fileSearchKey = JSON.stringify([fileSearchContext, revision, findQuery, find.caseSensitive, find.regex]);
  const [fileSearch, setFileSearch] = useState<{ context: string; key: string; keys?: Set<string>; error?: string }>();
  useEffect(() => {
    if (!fileFilter || !repo || !active || mode === 'history') return;
    let canceled = false;
    const done = (value: { keys?: Set<string>; error?: string }) => {
      if (!canceled) setFileSearch({ context: fileSearchContext, key: fileSearchKey, ...value });
    };
    void api.searchChanges(repo, findOptions, searchComparison).then(
      matches => done({ keys: new Set(matches.map(fileKey)) }), failure => done({ error: message(failure) }));
    return () => { canceled = true; };
  }, [fileFilter, fileSearchKey, Boolean(active)]);
  const fileResult = fileFilter && fileSearch?.context === fileSearchContext ? fileSearch : undefined;
  const fileKeys = fileResult?.keys;
  const matchedPaths = fileFilter && !pending ? scan?.paths : undefined;
  const changes = useMemo(() => fileKeys || matchedPaths ? allChanges.filter(item => item.area === 'conflict' ||
    fileKeys?.has(fileKey(item)) || matchedPaths?.has(item.path) ||
    findMatches([{ id: 'path', text: item.path }, { id: 'old', text: item.oldPath ?? '' }], findOptions, 1).total > 0) : allChanges,
    [allChanges, fileKeys, matchedPaths, findQuery, find.caseSensitive, find.regex]);
  const fileStatus = fileFilter ? { shown: changes.length, total: allChanges.length,
    searching: mode === 'history' ? pending : fileResult?.key !== fileSearchKey && !fileResult?.error, error: fileResult?.error } : undefined;
  const selectedFiles = changes.filter(item => fileSelection.keys.has(fileKey(item)));
  const currentKey = mode === 'history' ? selected : fileSelection.current;
  const change = changes.find(item => fileKey(item) === currentKey) ?? selectedFiles[0] ?? changes[0];
  const selectionKey = change ? fileKey(change) : undefined;
  const changeSignature = JSON.stringify(change);
  const comparisonKey = JSON.stringify(review?.comparison);
  const readingKey = JSON.stringify([identity, comparisonKey]);
  const position = useMemo(() => {
    const saved = reading.current.get(readingKey) ?? { path: '', offset: 0 };
    if (comparisonKey) reading.current.set(readingKey, saved);
    return saved;
  }, [readingKey]);
  const fileActionsAvailable = mode === 'changes' && Boolean(active) &&
    !busy && !creating && !removal && !form && !ignoring && !tagCommit && !showSettings && !showRemotes && !showStashes && !prompts.length && !confirmations.length;

  // Whether the review pane shows the Blast radius tab instead of the Diff tab.
  const [blastOpen, setBlastOpen] = useState(false);
  const [blastLevel, setBlastLevel] = useState<BlastLevel>('branch');
  const [blastHunk, setBlastHunk] = useState<{ repo: string; change: Change; hunk: string; comparison?: Comparison }>();
  const [blastState, setBlastState] = useState<BlastState>();
  // The cached risk of each repository's branch, which colors the Blast radius tab.
  const [branchRisk, setBranchRisk] = useState<Record<string, number | undefined>>({});
  // The remote each repository's branch is compared with, shared by its worktrees. Unset follows the tracked remote.
  const [blastRemotes, setBlastRemotes] = useState<Record<string, string | undefined>>({});
  const chosenBlastRemote = active && blastRemotes[active.repo.common];
  const blastRemote = active?.remotes.some(item => item.name === chosenBlastRemote) ? chosenBlastRemote : undefined;
  const blastRemoteNow = useRef(blastRemote);
  blastRemoteNow.current = blastRemote;
  const blastChoices = blastLevels.map(({ level, label }): BlastChoice => {
    const pick = (target?: BlastTarget, reason?: string) => ({ level, label, target, reason });
    const shown = review?.comparison;
    switch (level) {
      case 'hunk': return blastHunk?.repo === repo && blastHunk
        ? pick({ level, change: blastHunk.change, hunk: blastHunk.hunk, comparison: blastHunk.comparison })
        : pick(undefined, 'Choose Blast radius on a hunk to measure it.');
      case 'file': return change && change.area !== 'conflict'
        ? pick({ level, change, comparison: change.area === 'history' ? shown : undefined }) : pick(undefined, 'Select a file to measure it.');
      case 'commit': return mode === 'history' && commit && !comparison && shown
        ? pick({ level, comparison: shown }) : pick(undefined, 'Select a commit in History to measure it.');
      case 'branch': return pick({ level, remote: blastRemote });
      case 'working': return active?.changes.some(item => item.area !== 'conflict')
        ? pick({ level }) : pick(undefined, 'There are no uncommitted changes.');
      case 'range': return mode === 'history' && comparison && shown
        ? pick({ level, comparison: shown }) : pick(undefined, 'Choose Compare revisions in History to measure two revisions.');
    }
  });
  const blastTarget = blastChoices.find(item => item.level === blastLevel)?.target;
  const blastKey = JSON.stringify([repo, blastTarget ?? null]);
  const blastKeyNow = useRef(blastKey);
  blastKeyNow.current = blastKey;
  useEffect(() => {
    if (!blastOpen || !repo || !blastTarget) return;
    let canceled = false;
    const id = repo, key = blastKey, target = blastTarget;
    setBlastState(state => state?.key === key ? { ...state, loading: true } : { key, loading: true });
    void api.blastRadius(id, target).then(view => {
      if (canceled) return;
      setBlastState({ key, view, loading: false });
      if (target.level === 'branch') setBranchRisk(risks => ({ ...risks, [id]: view.result?.risk }));
    }, failure => { if (!canceled) setBlastState({ key, error: message(failure), loading: false }); });
    return () => { canceled = true; };
    // `active` changes on every refresh, so edits to the working tree are measured again.
  }, [blastOpen, blastKey, active]);
  const branchHead = active?.head;
  useEffect(() => {
    if (!repo || !branchHead) return;
    let canceled = false;
    const id = repo;
    void api.branchRisk(id, blastRemote).then(risk => { if (!canceled) setBranchRisk(risks => ({ ...risks, [id]: risk })); },
      () => { if (!canceled) setBranchRisk(risks => ({ ...risks, [id]: undefined })); });
    return () => { canceled = true; };
  }, [repo, branchHead, active?.branch, active?.upstream, active?.refsVersion, blastRemote]);
  function openBlast(level: BlastLevel) {
    setBlastLevel(level);
    setBlastOpen(true);
  }
  const blastFromHunk = useRef((_change: Change, _hunk: Hunk) => {});
  blastFromHunk.current = (item, hunk) => {
    if (!repo) return;
    setBlastHunk({ repo, change: item, hunk: [hunk.header, ...hunk.lines].join('\n'), comparison: item.area === 'history' ? review?.comparison : undefined });
    openBlast('hunk');
  };
  const blastHunkButton = (item: Change, hunk: Hunk) => <button type="button" className="agent-button small" key="blast"
    title="Show what depends on this hunk and how risky it is" onClick={() => blastFromHunk.current(item, hunk)}><Radar size={13} /> Blast radius</button>;
  /** Asks the agent for a new estimate of the selected level. Progress shows in the agent bar. */
  function analyzeBlast() {
    if (!repo || !blastTarget || (agentRuns[repo] && !agentRuns[repo].result)) return;
    const id = repo, key = blastKey, target = blastTarget;
    const finish = (result: AgentResult) => setAgentRuns(runs => runs[id] ? { ...runs, [id]: { ...runs[id], result } } : runs);
    setAgentRuns(runs => ({ ...runs, [id]: { name: 'Blast radius', steps: [], log: '' } }));
    void api.analyzeBlastRadius(id, target).then(({ view, run }) => {
      finish(run);
      if (!view) return;
      if (blastKeyNow.current === key) setBlastState({ key, view, loading: false });
      // The tab's color belongs to the remote being compared now, which can change while the agent works.
      if (target.level === 'branch' && (latestRepo.current !== id || blastRemoteNow.current === target.remote)) {
        setBranchRisk(risks => ({ ...risks, [id]: view.result?.risk }));
      }
    }, failure => finish({ status: 'failed', message: message(failure), undo: false }));
  }

  useEffect(() => {
    if (mode === 'history' || !repo || !active || !change) { setDiff(undefined); setConflict(undefined); setDiffError(undefined); return; }
    let canceled = false;
    setDiffError(undefined);
    if (change.area === 'conflict') {
      void api.conflict(repo, change).then(value => { if (!canceled) setConflict(value); },
        failure => { if (!canceled) setDiffError(message(failure)); });
    } else {
      void api.diff(repo, change).then(value => {
        if (!canceled) setDiff(previous => {
          if (previous?.kind === 'audio' && value.kind === 'audio' &&
            sameAudioSide(previous.before, value.before) && sameAudioSide(previous.after, value.after)) return previous;
          return value;
        });
      }, failure => { if (!canceled) setDiffError(message(failure)); });
    }
    return () => { canceled = true; };
  }, [repo, revision, changeSignature, comparisonKey, mode]);

  useEffect(() => { setDiff(undefined); setConflict(undefined); }, [repo, selectionKey, comparisonKey]);
  const head = active?.head;
  useEffect(() => {
    const timer = setTimeout(() => setHistoryQuery(query.trim()), 400);
    return () => clearTimeout(timer);
  }, [query]);
  const historySearch: HistorySearch | undefined = searchMode !== 'loaded' && historyQuery ? { kind: searchMode, query: historyQuery } : undefined;
  const historySearchKey = JSON.stringify(historySearch ?? null);
  useEffect(() => {
    if (mode !== 'history' || !historySearch || historySearch.kind === 'author') return;
    // Carry the search into the review pane so the matching lines are highlighted and only matching files are listed.
    setFind(state => ({ ...state, open: true, query: historySearch.query, caseSensitive: false, regex: false,
      filterFiles: historySearch.kind === 'changes' || state.filterFiles }));
  }, [historySearchKey]);
  useEffect(() => {
    if (!repo || !active || mode !== 'history') return;
    let canceled = false;
    setHistoryLoading(true);
    void api.history(repo, historyPath, historyLimit, historySearch).then(items => {
      if (canceled) return;
      setHistory(items);
      if (!comparison) setCommit(existing => items.find(item => item.id === existing?.id) ?? items[0]);
    }, failure => { if (!canceled) setError(message(failure)); }).finally(() => { if (!canceled) setHistoryLoading(false); });
    return () => { canceled = true; };
  }, [repo, Boolean(active), mode, historyPath, historyLimit, head, active?.branch, active?.refsVersion, historySearchKey]);

  const commitId = commit?.id;
  useEffect(() => {
    if (!repo || !active || mode !== 'history') return;
    if (!commitId && !comparison) { setReview(undefined); return; }
    let canceled = false;
    const target = comparison?.[1] ?? commitId!;
    setReview(undefined);
    void api.review(repo, target, comparison?.[0], parent).then(value => {
      if (!canceled) setReview(value);
    }, failure => { if (!canceled) setError(message(failure)); });
    return () => { canceled = true; };
  }, [repo, Boolean(active), mode, commitId, parent, comparison]);

  const conflictKey = JSON.stringify([identity, change?.path]);
  function updateConflictDraft(draft?: { original: Conflict; text: string }) {
    setConflictDrafts(previous => {
      const next = new Map(previous);
      if (draft) next.set(conflictKey, draft);
      else next.delete(conflictKey);
      return next;
    });
  }
  const shownConflict = change?.area === 'conflict' ? conflict : undefined;
  const shownDiff = change && change.area !== 'conflict' && !diffError ? diff : undefined;
  const segments = useMemo(() => mode === 'history' ? [] : shownConflict ? conflictSegments(shownConflict)
    : shownDiff?.kind === 'text' ? diffSegments(shownDiff.hunks) : [], [mode, shownConflict, shownDiff]);
  const localMatches = useMemo(() => findMatches(find.open ? segments : [], findOptions),
    [find.open, segments, findQuery, find.caseSensitive, find.regex]);
  const findResult = mode === 'history' ? scan ? { ...headerMatches, total: scan.total, capped: scan.capped } : headerMatches : localMatches;
  const findCurrent = findResult.total ? Math.min(findActive, findResult.total - 1) : 0;
  useEffect(() => {
    if (find.query === findQuery) return;
    const timer = setTimeout(() => setFindQuery(find.query), find.query ? 120 : 0);
    return () => clearTimeout(timer);
  }, [find.query, findQuery]);
  useEffect(() => {
    setFindActive(0);
    findJump.current = true;
  }, [find.open, findQuery, find.caseSensitive, find.regex, identity, mode, mode === 'changes' ? selectionKey : null, comparisonKey, commitId]);
  function revealMatch() {
    if (!findJump.current || !find.open || !findResult.total) return;
    const mark = document.querySelector('.review-panel mark.find-current');
    if (!mark) return;
    findJump.current = false;
    mark.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
  useEffect(() => {
    revealMatch();
    if (!findJump.current || !scan || !find.open) return;
    for (const [path, match] of scan.files) {
      if (findCurrent >= match.first && findCurrent < match.first + match.result.total) {
        navigation.current?.jump(path);
        break;
      }
    }
  }, [findCurrent, findStep, scan, find.open, findQuery, segments, headerMatches, comparisonKey]);
  function stepFind(direction: 1 | -1) {
    const total = findResult.total;
    if (!total) return;
    setFindActive((findCurrent + direction + total) % total);
    setFindStep(step => step + 1);
    findJump.current = true;
  }
  function openFind() {
    setBlastOpen(false);
    setFind(state => ({ ...state, open: true }));
    requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select(); });
  }

  const scrollTargets = '.sidebar-scroll,.history-list,.text-diff,.conflict-pane,.audio-review,#working-result';
  const scrollKey = (name: string) => JSON.stringify([identity, mode, name,
    name === 'sidebar-scroll' || name === 'history-list' ? null : [selectionKey, comparisonKey]]);
  const imageKey = scrollKey('image');
  const imageView = imageViews.current.get(imageKey) ?? { wipe: 50 };
  useLayoutEffect(() => {
    if (diff?.kind === 'image') imageViews.current.set(imageKey, imageView);
  }, [diff, imageKey, imageView]);
  function rememberScroll(node: HTMLElement) {
    if (!node.matches(scrollTargets) || node.closest('.history-diffs')) return;
    positions.current.set(scrollKey(node.id || node.classList[0]), [node.scrollLeft, node.scrollTop]);
  }
  useLayoutEffect(() => {
    if (!active) return;
    for (const node of document.querySelectorAll<HTMLElement>(scrollTargets)) {
      if (node.closest('.history-diffs')) continue;
      const position = positions.current.get(scrollKey(node.id || node.classList[0]));
      if (position) node.scrollTo(...position);
    }
  }, [identity, Boolean(active), mode, history, selectionKey, comparisonKey, diff, conflict]);

  function switchMode(next: Mode) {
    setSelected(undefined);
    setFileSelection(selection => ({ keys: new Set(), version: selection.version + 1 }));
    setMode(next);
  }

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

  function saveSession(next: TabSession) {
    const destination = next.tabs.find(tab => tab.path === next.activePath)?.repository;
    if (identity && destination?.id !== repo && active) {
      views.current.set(identity, {
        ...view,
        fileSelection: mode === 'changes' ? { ...fileSelection, current: selectionKey } : fileSelection,
        selected: mode === 'history' ? selectionKey : selected,
      });
    }
    updateSession(next);
    const worktrees = Object.fromEntries(next.tabs.flatMap(tab => {
      const selected = tab.repository?.path ?? tab.selectedPath;
      return selected && selected !== tab.path ? [[tab.path, selected]] : [];
    }));
    return api.saveWorkspace({ paths: next.tabs.map(tab => tab.path), activePath: next.activePath, worktrees })
      .then(() => true, failure => { setError(message(failure)); return false; });
  }

  async function activateWorktree(path: string) {
    if (!repo || !current) return;
    const opened = await api.switchWorktree(repo, path);
    if (!opened) return;
    try {
      pendingSnapshot.current = await api.snapshot(opened.id);
    } catch (failure) {
      await api.close(opened.id);
      throw failure;
    }
    const latest = sessionRef.current;
    const tabs = latest.tabs.map(tab => tab.path === current.path ? { ...tab, repository: opened } : tab);
    const saved = await saveSession({ ...latest, tabs });
    await api.close(repo);
    if (!saved) throw new Error('Switched folders but could not save the workspace.');
    return opened;
  }

  function createWorktree(input: NewWorktree, switchAfter: boolean) {
    if (!repo) return;
    void guarded(async () => {
      let path: string;
      try {
        path = await api.createWorktree(repo, input);
      } catch (failure) {
        setCreationError(message(failure));
        return;
      }
      setCreating(undefined);
      if (switchAfter) {
        try {
          if (!await activateWorktree(path)) throw new Error('Opening was canceled.');
        } catch (failure) {
          throw new Error('Worktree created at ' + path + '. Open it from the dropdown. ' + message(failure));
        }
      } else await refresh(repo);
    });
  }

  function inspectRemoval(path: string) {
    if (!repo) return;
    void guarded(async () => {
      const preview = await api.inspectRemoval(repo, path);
      if (path === repo && !preview.mainPath) throw new Error('Switch to another worktree first. No main worktree is available.');
      const owner = JSON.stringify([path, preview.identity]);
      const drafts = [];
      if (localStorage.getItem('commit:' + owner)) drafts.push('an unfinished commit message');
      if ([...conflictDrafts.keys()].some(key => JSON.parse(key)[0] === owner)) drafts.push('unfinished conflict edits');
      setRemoval({ preview, drafts });
    });
  }

  function removeWorktree(deleteBranch: boolean) {
    if (!removal || !current?.repository) return;
    const { preview } = removal;
    const original = current.repository;
    setRemoval(undefined);
    void guarded(async () => {
      const survivor = preview.path === original.path ? await activateWorktree(preview.mainPath!) : original;
      if (!survivor) return;
      // Restoring a tab begins at its original path, even after switching to a different folder.
      if (current.path === preview.path) {
        const latest = sessionRef.current;
        const tabs = latest.tabs.map(tab => tab.path === preview.path
          ? { repository: survivor, path: survivor.path, name: survivor.name } : tab);
        if (!await saveSession({ tabs, activePath: survivor.path })) return;
      }
      const warning = await api.removeWorktree(survivor.id, preview, deleteBranch);
      const owner = JSON.stringify([preview.path, preview.identity]);
      views.current.delete(owner);
      for (const cache of [positions.current, imageViews.current, reading.current]) {
        for (const key of cache.keys()) if (JSON.parse(key)[0] === owner) cache.delete(key);
      }
      setConflictDrafts(previous => new Map([...previous].filter(([key]) => JSON.parse(key)[0] !== owner)));
      forgetCount(original.common, preview.path);
      localStorage.removeItem('commit:' + owner);
      setSettings(await api.settings());
      await refresh(survivor.id);
      if (warning) setError(warning);
    });
  }

  function selectTab(path: string | null) {
    if (running.current) return;
    const latest = sessionRef.current;
    if (path !== latest.activePath) saveSession({ ...latest, activePath: path });
  }

  function moveTab(path: string, index: number) {
    const latest = sessionRef.current;
    const from = latest.tabs.findIndex(tab => tab.path === path);
    if (from < 0 || from === index || index < 0 || index >= latest.tabs.length) return;
    const tabs = [...latest.tabs];
    const [tab] = tabs.splice(from, 1);
    tabs.splice(index, 0, tab);
    saveSession({ ...latest, tabs });
  }

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      if (active && !creating && !removal && !event.altKey && !target.closest('dialog')) {
        if (command && !event.shiftKey && key === 'f') { event.preventDefault(); openFind(); return; }
        if (find.open && (event.key === 'F3' || (command && key === 'g'))) {
          event.preventDefault(); stepFind(event.shiftKey ? -1 : 1); return;
        }
      }
      if (!command) return;
      if (creating || removal || tagCommit || ignoring) return;
      if (key === 'o') { event.preventDefault(); open('open'); }
      if (key === 'r') { event.preventDefault(); if (repo) void refresh(repo); }
      if (!fileActionsAvailable || event.defaultPrevented || event.repeat || event.altKey || event.shiftKey ||
        target.isContentEditable || target.closest('input, textarea, select, dialog')) return;
      const area = selectedFiles[0]?.area;
      if (key === 't' && (area === 'staged' || (area && isWorktreeFile(area)))) {
        event.preventDefault(); runFileAction(area === 'staged' ? 'unstage' : 'stage');
      } else if (key === 'u' && area === 'staged') {
        event.preventDefault(); runFileAction('unstage');
      } else if (key === 'j' && area && isWorktreeFile(area)) {
        event.preventDefault(); runFileAction('discard');
      }
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  });

  function open(kind: OpenMode, path?: string) {
    if (!sessionReady) return;
    if (kind === 'clone') {
      setForm({ title: 'Clone repository', fields: [{ label: 'Git remote URL or local path' }], button: 'Choose destination',
        submit: ([source]) => openFolder(kind, undefined, source) });
    } else void openFolder(kind, path);
  }

  function openFolder(kind: OpenMode, path?: string, source?: string, retryPath?: string) {
    return guarded(async () => {
      const directory = path ?? await api.directory();
      if (!directory) return;
      const opened = await api.open(directory, kind, source);
      if (!opened) return;
      const latest = sessionRef.current;
      const existing = latest.tabs.find(tab => tab.repository?.common === opened.common)
        ?? latest.tabs.find(tab => tab.path === opened.path);
      if (existing?.repository) {
        const tabs = latest.tabs.filter(tab => tab === existing || tab.path !== retryPath)
          .map(tab => tab === existing ? { ...tab, repository: opened } : tab);
        saveSession({ tabs, activePath: existing.path });
        if (existing.repository.id !== opened.id) await api.close(existing.repository.id);
        return;
      }
      const placeholder = retryPath && latest.tabs.find(tab => tab.path === retryPath);
      if (retryPath && !placeholder) {
        if (!existing) await api.close(opened.id);
        return;
      }
      const ready = { name: opened.name, path: opened.path, repository: opened };
      const replace = existing ?? placeholder;
      const tabs = replace
        ? latest.tabs.filter(tab => tab !== placeholder || replace === placeholder).map(tab => tab === replace ? ready : tab)
        : [...latest.tabs, ready];
      const activePath = !retryPath || latest.activePath === retryPath ? opened.path : latest.activePath;
      saveSession({ tabs, activePath });
      setSettings(await api.settings());
    });
  }

  function closeTab(path: string) {
    if (running.current) return;
    const latest = sessionRef.current;
    const tab = latest.tabs.find(item => item.path === path);
    if (!tab) return;
    const tabs = latest.tabs.filter(item => item !== tab);
    saveSession({ tabs, activePath: path === latest.activePath ? tabs.at(-1)?.path ?? null : latest.activePath });
    const owner = JSON.stringify([tab.repository?.id ?? path, tab.repository?.identity]);
    views.current.delete(owner);
    for (const cache of [positions.current, imageViews.current, reading.current]) {
      for (const key of cache.keys()) if (JSON.parse(key)[0] === owner) cache.delete(key);
    }
    void api.close(tab.repository?.id ?? path).catch(failure => setError(message(failure)));
  }

  function run(action: Action, after?: (result: string | void) => void) {
    if (!repo) return Promise.resolve();
    const id = repo;
    return guarded(async () => {
      try {
        const result = await api.action(id, action);
        if (result !== false) after?.(result);
      }
      finally { if (latestRepo.current === id) await refresh(id); }
    });
  }

  function runFileAction(name: FileAction) {
    if (!repo || !fileActionsAvailable || !selectedFiles.length) return;
    const id = repo;
    const version = fileSelection.version;
    const files = [...selectedFiles];
    if (name === 'ignore') { setError(''); setIgnoring(files); return; }
    const current = files.findIndex(item => fileKey(item) === currentKey);
    if (current > 0) files.unshift(...files.splice(current, 1));
    void run({ name, changes: files }, () => {
      if (name !== 'discard' && latestRepo.current === id) {
        movedFiles.current = { repo: id, version, paths: files.map(item => item.path), staged: name === 'stage' };
      }
    });
  }

  /**
   * Runs an agent action, first asking its `input` question when it has one. With `commit`, an agent-written
   * message is committed right away if the commit form is still empty; otherwise it fills the form.
   */
  function startAgent(action: AgentAction, inputs: AgentInputs = {}, commit = false) {
    if (!repo || (agentRuns[repo] && !agentRuns[repo].result)) return;
    if (action.input && inputs.input === undefined) {
      setForm({ title: action.name, fields: [{ label: action.input }], button: 'Ask agent',
        submit: ([input]) => startAgent(action, { ...inputs, input }, commit) });
      return;
    }
    const id = repo;
    const key = draftKey;
    const finish = (result: AgentResult) => setAgentRuns(runs => runs[id] ? { ...runs, [id]: { ...runs[id], result } } : runs);
    setAgentRuns(runs => ({ ...runs, [id]: { name: action.name, steps: [], log: '' } }));
    void api.runAgentAction(id, action.name, inputs).then(result => {
      finish(result);
      if (!result.commitMessage) return;
      const [first, ...rest] = result.commitMessage.split('\n');
      const summary = first.trim();
      const empty = !draftNow.current.summary.trim() && !draftNow.current.body.trim();
      if (commit && empty && latestRepo.current === id) {
        // Fill the form first, so the message is kept if Git refuses the commit.
        updateDraft(summary, rest.join('\n').trim());
        void run({ name: 'commit', value: result.commitMessage }, () => {
          updateDraft('', '');
          finish({ ...result, message: `Committed “${summary}”.` });
        });
        return;
      }
      if (latestRepo.current === id) updateDraft(summary, rest.join('\n').trim());
      else if (key) {
        try { localStorage.setItem(key, JSON.stringify({ summary: first.trim(), body: rest.join('\n').trim() })); }
        catch { setError('Could not save the commit draft on this device.'); }
      }
    }, failure => finish({ status: 'failed', message: message(failure), undo: false }))
      .finally(() => { if (latestRepo.current === id) void refresh(id); });
  }

  function undoAgent() {
    if (!repo) return;
    const id = repo;
    void guarded(async () => {
      if (await api.undoAgentAction(id)) setAgentRuns(runs => { const next = { ...runs }; delete next[id]; return next; });
      if (latestRepo.current === id) await refresh(id);
    });
  }

  function ask(title: string, name: ActionName, fields: Field[], defaults?: Partial<Action>) {
    setForm({ title, fields, button: title, submit: ([value, secondary]) => run({ name, value, secondary, ...defaults }) });
  }

  function compare() {
    if (!active) return;
    const refs = choices(active.refs);
    if (!refs.length) return;
    setForm({ title: 'Compare revisions', fields: [{ label: 'Base (before)', options: refs }, { label: 'Target (after)', options: refs }],
      button: 'Compare', submit: ([base, tip]) => {
        setComparison([base, tip]); setCommit(undefined); setParent(0); switchMode('history');
      } });
  }

  function commitAction(name: 'cherryPick' | 'revert', item: Commit) {
    const title = name === 'revert' ? 'Revert commit' : 'Cherry-pick commit';
    if (item.parents.length < 2 && name === 'cherryPick') {
      void run({ name, value: item.id });
      return;
    }
    setForm({
      title: title + ' ' + item.id.slice(0, 8),
      fields: item.parents.length > 1 ? [{
        label: 'Mainline parent',
        options: item.parents.map((id, index) => ({ name: 'Parent ' + (index + 1) + ' · ' + id.slice(0, 8), value: String(index + 1) })),
        value: String(parent + 1),
      }] : [],
      button: title,
      submit: ([mainline]) => run({ name, value: item.id, secondary: mainline }),
    });
  }

  function fileHistory(path: string) {
    setHistoryPath(path); setHistoryLimit(150); setCommit(undefined); setParent(0); setComparison(undefined); switchMode('history');
  }

  function saveCommit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (agentCommit && body.trim()) { setError('Add a summary, or clear the description to let the agent write the message.'); return; }
    const save = () => {
      if (agentCommit && messageWriter) { startAgent(messageWriter, {}, true); return; }
      const value = [summary.trim(), body.trim()].filter(Boolean).join('\n\n');
      void run({ name: amend ? 'amend' : 'commit', value }, () => { updateDraft('', ''); setAmend(false); });
    };
    if (amend || staged) { save(); return; }
    // With nothing staged, Commit stages every change first, including untracked files.
    let ready = false;
    void run({ name: 'stage', changes: unstagedChanges }, () => { ready = true; }).then(() => { if (ready) save(); });
  }

  const counts = active?.changes.length ?? 0;
  const staged = active?.changes.filter(item => item.area === 'staged').length ?? 0;
  const unstagedChanges = active?.changes.filter(item => isWorktreeFile(item.area)) ?? [];
  // The files Commit includes: the staged ones, or every change when nothing is staged.
  const committing = staged || unstagedChanges.length;
  const conflicts = active?.changes.some(item => item.area === 'conflict');
  const branchChoices = choices(active?.branches ?? []);
  const refs = choices(active?.refs.filter(ref => ref !== 'refs/heads/' + active.branch) ?? []);
  const tags = refs.filter(ref => ref.value.startsWith('refs/tags/'));
  // The branch menu lists the current branch first, and tags with the highest version first.
  const branchNames = useMemo(() => [...active?.branches ?? []].sort((a, b) => Number(b === active?.branch) - Number(a === active?.branch)),
    [active?.branches, active?.branch]);
  const tagNames = useMemo(() => (active?.refs ?? []).filter(ref => ref.startsWith('refs/tags/')).map(ref => ref.slice('refs/tags/'.length))
    .sort(newestVersionFirst), [active?.refs]);
  const remotes = choices(active?.remotes.map(remote => remote.name) ?? []);
  const destination = active?.pushTarget;
  const upstreamRemote = active?.remotes.find(remote => active.upstream?.startsWith(remote.name + '/'))?.name;
  const canChooseRemote = !busy && remotes.length > 0;
  const canPullFrom = canChooseRemote && active?.branch !== '(detached)';
  const chooseRemote = (title: string, name: ActionName, value = destination?.remote) =>
    ask(title, name, [{ label: 'Remote', options: remotes, value }], name === 'fetch' ? undefined : { branch: active?.branch });
  const agentRun = repo ? agentRuns[repo] : undefined;
  const agentRunning = Boolean(agentRun && !agentRun.result);
  // The action that writes a commit message when Commit is chosen with an empty summary.
  const messageWriter = agentCatalog?.actions.find(action => action.contexts.includes('commit') &&
    action.steps.some(step => 'agent' in step && step.output === 'commitMessage'));
  const agentFound = Boolean(agentCatalog?.agents.find(agent => agent.id === agentCatalog.agent)?.installed);
  const agentCommit = !amend && committing > 0 && !summary.trim() && Boolean(messageWriter) && agentFound;
  const startAgentLatest = useRef(startAgent);
  startAgentLatest.current = startAgent;
  // Only actions that do not edit files make sense on a past revision. Kept stable so long reviews do not redraw.
  const historyHunkActions = useCallback((change: Change, hunk: Hunk) => active && <><AgentButtons catalog={agentCatalog}
    context="hunk" snapshot={active} running={agentRunning} small only={action => !editsFiles(action)}
    start={action => startAgentLatest.current(action, hunkInputs(change, hunk))} />{blastHunkButton(change, hunk)}</>, [agentCatalog, agentRunning, active]);


  return <div className="shell">
    <header className="navbar">
      <button className="brand" title="Repository home" aria-label="Repository home" onClick={() => selectTab(null)}><span><GitFork size={18} /></span>Git Warden</button>
      <RepositoryTabs tabs={session.tabs} activePath={session.activePath} disabled={busy || !sessionReady}
        select={selectTab} close={closeTab} move={moveTab} open={() => open('open')} />
      <button className="icon settings-button" aria-label="Settings" title="Settings" onClick={() => { loadAgents(); setShowSettings(true); }}><Settings2 size={18} /></button>
    </header>

    {error && <div className="error-bar" role="alert"><TriangleAlert size={16} /><pre>{error}</pre><button className="icon" aria-label="Dismiss error" onClick={() => setError('')}><X size={16} /></button></div>}

    {!current ? <Welcome settings={settings} open={open} busy={busy || !sessionReady} pick={() => setShowSettings(true)} /> :
      current.error ? <section className="empty" aria-label="Repository unavailable">
        <span className="empty-icon"><TriangleAlert size={24} /></span>
        <h2>{current.name}</h2><p>{current.path}</p><p>{current.error}</p>
        <div className="file-actions">
          <button className="primary" disabled={busy} onClick={() => void openFolder('open', current.path, undefined, current.path)}>Retry</button>
          <button onClick={() => closeTab(current.path)}>Close tab</button>
        </div>
      </section> :
      !active ? <Empty title="Loading repository…" detail={current.path} /> : <>
        <div className="repo-toolbar">
          <WorktreeMenu key={repo} active={active} name={current.name} busy={busy}
            choose={path => void guarded(async () => { await activateWorktree(path); })}
            create={entries => { setCreationError(''); setCreating(entries); void refresh(active.repo.id); }}
            remove={inspectRemoval} />
          <details className="menu branch-menu" onToggle={event => setBranchMenuOpen(event.currentTarget.open)}>
            <summary title={active.branch === '(detached)' ? 'Detached HEAD' : active.branch}><GitBranch size={16} /><span className="menu-label">{active.branch === '(detached)' ? 'Detached HEAD' : active.branch}</span><ChevronDown size={14} /></summary>
            <div className="popover" onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.parentElement?.removeAttribute('open'); }}>
              {branchMenuOpen && <>
                <RefList title="Branches" noun="branch" icon={<GitBranch size={14} />} names={branchNames} current={active.branch}
                  disabled={busy} autoFocus describe={name => 'Switch to ' + name} choose={value => void run({ name: 'switch', value })} />
                <RefList title="Tags" noun="tag" icon={<Tag size={14} />} names={tagNames} disabled={busy}
                  describe={name => `Check out ${name} with a detached HEAD`}
                  choose={name => void run({ name: 'switchTag', value: 'refs/tags/' + name })} />
                <hr />
              </>}
              <button disabled={busy} onClick={() => ask('Create branch', 'createBranch', [
                { label: 'Branch name' }, { label: 'Start from', optional: true, value: '', options: [
                  { name: 'Current HEAD', value: '' }, ...choices(active.refs),
                ] },
              ])}>Create branch</button>
              <button disabled={busy || !branchChoices.length} onClick={() => ask('Switch branch', 'switch', [{ label: 'Local branch', options: branchChoices }])}>Switch branch</button>
              <button disabled={busy || !branchChoices.length} onClick={() => ask('Rename branch', 'renameBranch', [{ label: 'Local branch', options: branchChoices, value: active.branch }, { label: 'New name' }])}>Rename branch</button>
              <button disabled={busy || !branchChoices.some(branch => branch.value !== active.branch)} onClick={() => ask('Delete branch', 'deleteBranch', [{ label: 'Local branch', options: branchChoices.filter(branch => branch.value !== active.branch) }])}>Delete merged branch</button>
              <hr />
              <button disabled={busy || !refs.length} onClick={() => ask('Merge into current branch', 'merge', [{ label: 'Branch or tag', options: refs }])}>Merge into current branch</button>
              <button disabled={busy || !refs.length} onClick={() => ask('Rebase current branch', 'rebase', [{ label: 'Rebase onto', options: refs }])}>Rebase current branch</button>
              <button disabled={busy || !active.head} onClick={() => { setError(''); setTagCommit(active.head); }}>Edit Tags</button>
              <button disabled={busy || !tags.length || !remotes.length} onClick={() => ask('Push tag', 'pushTag', [
                { label: 'Local tag', options: tags },
                { label: 'Remote', options: remotes, value: destination?.remote },
              ])}>Push tag</button>
            </div>
          </details>
          <div className="tracking">{active.upstream && <><span title={active.upstream}>{active.upstream}</span><span title="Commits ahead"><ArrowUp size={13} />{active.ahead}</span><span title="Commits behind"><ArrowDown size={13} />{active.behind}</span></>}</div>
          <div className="sync-actions">
            <RemoteButton title="Fetch from all remotes" disabled={busy || !remotes.length} canChoose={canChooseRemote}
              run={() => void run({ name: 'fetch' })} choose={() => chooseRemote('Fetch from remote', 'fetch')}>
              <RefreshCw size={15} /> Fetch
            </RemoteButton>
            <RemoteButton title={active.upstream ? 'Pull from ' + active.upstream : 'Pull'} disabled={busy || !active.upstream} canChoose={canPullFrom}
              run={() => void run({ name: 'pull' })} choose={() => chooseRemote('Pull from remote', 'pull', upstreamRemote)}>
              <ArrowDown size={15} /> Pull
            </RemoteButton>
            {active.upstream && destination ? <RemoteButton className="primary" disabled={busy} canChoose={canChooseRemote}
              title={'Push to ' + destination.remote + '/' + destination.ref.replace('refs/heads/', '')}
              run={() => void run({ name: 'push', value: destination.remote, secondary: destination.ref, branch: active.branch })}
              choose={() => chooseRemote('Push to remote', 'push')}>
              <ArrowUp size={15} /> <span>Push to {destination.remote}/{destination.ref.replace('refs/heads/', '')}</span>
            </RemoteButton> : <button className="primary" disabled={busy || !active.head || !remotes.length || active.branch === '(detached)'}
              onClick={() => ask('Publish branch', 'publish', [{ label: 'Remote', options: remotes, value: destination?.remote }], { branch: active.branch })}><ArrowUp size={15} /> Publish</button>}
            <button onClick={() => setShowRemotes(true)}>Remotes</button>
          </div>
          <AgentMenu catalog={agentCatalog} snapshot={active} running={agentRunning} reload={loadAgents} start={startAgent}
            chooseRemote={action => setForm({ title: action.name, button: action.name,
              fields: [{ label: 'Remote', options: remotes, value: upstreamRemote ?? destination?.remote }],
              submit: ([remote]) => startAgent(action, { remote }) })}
            edit={() => void api.editAgentActions().catch(failure => setError(message(failure)))} />
        </div>
        {active.ahead > 0 && active.behind > 0 && <div className="operation-bar">
          <GitMerge size={17} /><span><strong>Branches diverged.</strong> {active.branch} and {active.upstream}</span>
          <RemoteButton title={'Pull from ' + active.upstream} disabled={busy || Boolean(active.operation)}
            canChoose={canPullFrom && !active.operation} run={() => void run({ name: 'pullMerge' })}
            choose={() => chooseRemote('Pull with merge', 'pullMerge', upstreamRemote)}>Pull with merge</RemoteButton>
          <RemoteButton title={'Pull from ' + active.upstream} disabled={busy || Boolean(active.operation)}
            canChoose={canPullFrom && !active.operation} run={() => void run({ name: 'pullRebase' })}
            choose={() => chooseRemote('Pull with rebase', 'pullRebase', upstreamRemote)}>Pull with rebase</RemoteButton>
        </div>}
        {active.operation && <div className="operation-bar">
          <TriangleAlert size={17} /><span><strong>{active.operation.kind} in progress</strong>{conflicts ? ' · Resolve the conflicted files to continue.' : ''}</span>
          <AgentButtons catalog={agentCatalog} context="operation" snapshot={active} running={agentRunning} start={startAgent} />
          <button disabled={busy} onClick={() => void run({ name: 'abort' })}>Abort</button>
          {active.operation.canSkip && <button disabled={busy} onClick={() => void run({ name: 'skip' })}>Skip</button>}
          <button className="primary" disabled={busy || conflicts} onClick={() => void run({ name: 'continue' })}>Continue</button>
        </div>}
        {[...conflictDrafts].map(([key, draft]) => {
          const [owner, path] = JSON.parse(key);
          if (owner !== identity || active.changes.some(item => item.area === 'conflict' && item.path === path)) return null;
          return <details key={key} className="draft-recovery"><summary>Conflict no longer present · Recover edits to {path}</summary>
            <textarea readOnly value={draft.text} aria-label="Saved conflict edits" />
            <button onClick={() => setConflictDrafts(previous => {
              const next = new Map(previous); next.delete(key); return next;
            })}>Dismiss draft</button></details>;
        })}
        <main className="workspace" onScrollCapture={event => rememberScroll(event.target as HTMLElement)}>
          <aside className="sidebar">
            <div className="view-tabs" aria-label="Repository views">
              <button aria-pressed={mode === 'changes'} onClick={() => switchMode('changes')}><Layers3 size={16} /> Changes <span>{counts}</span></button>
              <button aria-pressed={mode === 'history'} onClick={() => switchMode('history')}><History size={16} /> History</button>
            </div>
            {mode === 'changes' ? <>
              <div className="sidebar-scroll">
                {counts ? <FileList key={repo} changes={changes} current={selectionKey} selection={fileSelection.keys}
                  actionsAvailable={fileActionsAvailable} onSelect={selectFile} onAction={runFileAction} />
                  : <p className="sidebar-empty"><Check size={15} /> Working tree clean</p>}
                {counts > 0 && !changes.length && <p className="sidebar-empty">No files match “{findQuery}”</p>}
              </div>
              <div className="stash-bar"><button onClick={() => setShowStashes(true)}><Archive size={15} /> Stashes <span>{active.stashes.length}</span></button>
                <button className="icon" title="Stash changes" aria-label="Stash changes" disabled={busy || !counts || conflicts}
                  onClick={() => ask('Stash changes', 'stash', [{ label: 'Message (optional)', optional: true }])}><Plus size={16} /></button></div>
              <form className="commit-form" onSubmit={saveCommit}>
                <label htmlFor="commit-summary">Commit changes</label>
                <input id="commit-summary" value={summary} onChange={event => updateDraft(event.target.value, body)}
                  placeholder={messageWriter && agentFound && !amend ? 'Summary (leave empty for the agent)' : 'Summary'} />
                <textarea aria-label="Commit description" value={body} onChange={event => updateDraft(summary, event.target.value)} placeholder="Description (optional)" rows={3} />
                <div className="agent-inline"><AgentButtons catalog={agentCatalog} context="commit" snapshot={active} running={agentRunning} start={startAgent} /></div>
                {active.head && <label className="check"><input type="checkbox" checked={amend} onChange={event => setAmend(event.target.checked)} /> Amend latest commit</label>}
                <button className="primary" disabled={busy || conflicts || Boolean(active.operation) ||
                  (!amend && (!committing || (!summary.trim() && !agentCommit))) || (agentCommit && agentRunning)}
                  title={[!amend && !staged && committing ? 'Nothing is staged, so every change is staged and committed, including untracked files.' : '',
                    agentCommit ? 'The agent writes the message, then Git Warden commits.' : ''].filter(Boolean).join(' ') || undefined}>
                  {agentCommit ? <Sparkles size={17} /> : <GitCommitHorizontal size={17} />} {amend ? 'Amend commit' : committing
                    ? (staged || committing === 1 ? 'Commit ' : 'Commit all ') + committing + (committing === 1 ? ' file' : ' files') + (agentCommit ? ' with agent message' : '') : 'Commit'}
                </button>
              </form>
            </> : <>
              <button className="compare-button" disabled={!active.refs.length} onClick={compare}><GitCompareArrows size={16} /> Compare revisions</button>
              <HistoryList query={query} setQuery={setQuery} searchMode={searchMode} setSearchMode={setSearchMode} commits={history} selected={commitId} path={historyPath} busy={historyLoading} select={item => {
                setCommit(item); setComparison(undefined); setParent(0); setSelected(undefined);
              }} clear={() => { setHistoryPath(undefined); setCommit(undefined); }} count={historyLimit}
                more={() => setHistoryLimit(limit => Math.min(1000, limit + 150))} />
            </>}
          </aside>
          <section className="review-panel" aria-label="Repository review"><HighlightProvider value={{ result: find.open ? findResult : undefined, active: findCurrent }}>
            {/* The Diff tab stays mounted while Blast radius shows, so its scroll position and previews are kept. */}
            <div className="review-view" id="review-diff" role="tabpanel" aria-labelledby="review-tab-diff" hidden={blastOpen}>
            {find.open && <FindBar state={find} update={setFind} result={findResult} active={findCurrent} step={stepFind}
              searchable={historyHeader || segments.length > 0} pending={find.query !== findQuery}
              progress={pending ? (scan?.done ?? 0) + ' / ' + allChanges.length + ' files scanned' : undefined} skipped={scan?.skipped} input={findInput} files={fileStatus}
              close={() => setFind(state => ({ ...state, open: false }))} />}
            {mode === 'history' && (commit || comparison) && <div className="history-header">
              <div><h2>{comparison ? 'Revision comparison' : <Marked id="subject" text={commit?.subject || '(no subject)'} />}</h2>
                <div className="history-meta"><p>{comparison ? comparison.map(ref => choices([ref])[0].name).join(' → ') : [
                  commit?.id.slice(0, 12), commit?.author,
                  commit && new Date(commit.date).toLocaleString(undefined, {
                    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
                  }),
                ].filter(Boolean).join(' · ')}</p>
                {messageBody && <button className="description-toggle" aria-expanded={descriptionShown} aria-controls="commit-description"
                  title={showDescription ? 'Hide the commit description' : 'Show the commit description'}
                  onClick={() => setShowDescription(!showDescription)}>
                  Description {descriptionShown ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>}</div></div>
              <div className="file-actions">
                {commit && commit.parents.length > 1 && <select aria-label="Merge commit parent" value={parent}
                  onChange={event => { setSelected(undefined); setParent(Number(event.target.value)); }}>
                  {commit.parents.map((id, index) => <option value={index} key={id}>Parent {index + 1} · {id.slice(0, 8)}</option>)}
                </select>}
                <button onClick={() => openBlast(comparison ? 'range' : 'commit')}
                  title={comparison ? 'Show what depends on these changes and how risky they are' : 'Show what depends on this commit and how risky it is'}>
                  <Radar size={15} /> Blast radius</button>
                {commit && <>
                  <button disabled={busy} onClick={() => commitAction('cherryPick', commit)}>Cherry-pick</button>
                  <button disabled={busy} onClick={() => commitAction('revert', commit)}>Revert</button>
                  <button disabled={busy} onClick={() => { setError(''); setTagCommit(commit.id); }}>Edit Tags</button>
                </>}
              </div>
              {descriptionShown && <pre id="commit-description" className="commit-message"><Marked id="message" text={messageBody} /></pre>}
              {!!changes.length && <select className="history-files" aria-label="Commit changed file" value={selectionKey}
                onChange={event => navigation.current?.jump(changes[event.target.selectedIndex].path)}>
                {changes.map(item => <option key={fileKey(item)} value={fileKey(item)}>{item.status} · {item.oldPath ? item.oldPath + ' → ' : ''}{item.path}</option>)}
              </select>}
            </div>}
            {!change ? <Empty title={allChanges.length ? 'No matching files' : mode === 'changes' ? 'Working tree clean' : review ? 'No file changes' : commit || comparison ? 'Loading revision…' : 'No commit selected'}
              detail={allChanges.length ? 'No file name or change matches the search. Turn off file filtering to see every file.' : mode === 'changes' ? 'New changes will show up here as you work.' : undefined} />
              : change.area === 'conflict' ? <ConflictPane key={conflictKey} draft={conflictDrafts.get(conflictKey)} update={updateConflictDraft} change={change} conflict={conflict} operation={active.operation}
                busy={busy} onAction={value => void run(value, () => updateConflictDraft())} error={diffError}
                actions={working => conflict && <AgentButtons catalog={agentCatalog} context="conflict" snapshot={active}
                  running={agentRunning} start={action => startAgent(action, conflictInputs(change, conflict, working))} />} /> :
                source ? <HistoryDiff key={readingKey} source={source} changes={changes} position={position}
                  select={path => setSelected(fileKey({ area: 'history', path }))} navigation={navigation}
                  textMode={textMode} setTextMode={setTextMode} scan={find.open ? scan : undefined} active={findCurrent} views={imageViews.current}
                  hunkActions={historyHunkActions}
                  viewKey={path => JSON.stringify([identity, comparisonKey, path])} onRendered={revealMatch} /> :
                <ReviewPane key={imageKey} imageView={imageView} textMode={textMode} setTextMode={setTextMode} change={change} diff={diff} busy={busy} error={diffError}
                  hunkActions={mode === 'changes' ? (hunk, _index) => <><AgentButtons catalog={agentCatalog} context="hunk" snapshot={active}
                    running={agentRunning} small start={action => startAgent(action, hunkInputs(change, hunk))}
                    only={action => !editsFiles(action) || change.area === 'unstaged' || change.area === 'untracked'} />{blastHunkButton(change, hunk)}</> : undefined}
                  fileHistory={mode === 'changes' ? fileHistory : undefined} onAction={value => void run(value)} />}
            </div>
            {blastOpen && <div className="review-view" id="review-blast" role="tabpanel" aria-labelledby="review-tab-blast">
              <BlastPanel choices={blastChoices} level={blastLevel} choose={setBlastLevel}
                state={blastState?.key === blastKey ? blastState : undefined} running={agentRunning} agentFound={agentFound}
                analyze={analyzeBlast} remotes={active.remotes.map(item => item.name)} remote={blastRemote}
                compareWith={remote => setBlastRemotes(chosen => ({ ...chosen, [active.repo.common]: remote }))} /></div>}
            <ReviewTabs blast={blastOpen} show={setBlastOpen} risk={repo ? branchRisk[repo] : undefined} />
          </HighlightProvider></section>
        </main>
        {agentRun && <AgentBar run={agentRun} cancel={() => repo && void api.cancelAgentAction(repo)} undo={undoAgent}
          dismiss={() => setAgentRuns(runs => { const next = { ...runs }; if (repo) delete next[repo]; return next; })} />}
      </>}
    <footer className="statusbar">
      <span>{active ? <><GitBranch size={14} /> {active.branch}</> : <><GitFork size={14} /> Git Warden</>}</span>
      <span className="live-status" role="status">{busy ? progress || 'Running Git…' : active ? 'Ready' : ''}</span>
      {active && <button className="icon" aria-label="Refresh repository" title="Refresh repository" onClick={() => repo && void refresh(repo)}><RefreshCw size={14} /></button>}
    </footer>
    {creating && active && <Modal title="Create worktree" onCancel={() => { if (!busy) setCreating(undefined); }}>
      <CreateWorktree active={active} entries={creating} busy={busy} error={creationError}
        submit={createWorktree} cancel={() => setCreating(undefined)} />
    </Modal>}
    {removal && repo && <Modal title="Remove worktree" onCancel={() => setRemoval(undefined)}>
      <RemoveWorktree preview={removal.preview} drafts={removal.drafts} current={repo}
        submit={removeWorktree} cancel={() => setRemoval(undefined)} />
    </Modal>}
    {form && <FormModal form={form} close={() => setForm(undefined)} />}
    {showSettings && <Modal title="Settings" onCancel={() => setShowSettings(false)}>
      <label>Theme <select value={settings.theme} onChange={event => {
        void api.theme(event.target.value as Theme).then(setSettings, failure => setError(message(failure)));
      }}><option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option></select></label>
      <label>Coding agent <select value={agentCatalog?.chosen ? agentCatalog.agent : ''} disabled={!agentCatalog?.agents.length} onChange={event => {
        void api.chooseAgent(event.target.value).then(next => { setSettings(next); loadAgents(); }, failure => setError(message(failure)));
      }}>
        <option value="">Automatic{agentCatalog && !agentCatalog.chosen && agentCatalog.agents.some(agent => agent.installed)
          ? ' · ' + agentCatalog.agents.find(agent => agent.id === agentCatalog.agent)?.name : ''}</option>
        {agentCatalog?.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}{agent.installed ? '' : ' (not found)'}</option>)}
      </select></label>
      {agentCatalog && !agentCatalog.error && <AgentStatus catalog={agentCatalog} />}
      {agentCatalog?.error && <p className="agent-error" role="alert">{agentCatalog.error}</p>}
      <div className="setting-path"><CircleHelp size={16} /><span>{settings.git ?? (settings.gitVersion ? 'Git from your PATH' : 'Git was not found on your PATH')}</span></div>
      {settings.gitVersion && <p className="muted git-version">{settings.gitVersion}</p>}
      <div className="modal-actions"><button onClick={() => void api.editAgentActions().catch(failure => setError(message(failure)))}>Edit agent actions</button>
        <button onClick={() => void api.resetAgentActions().then(reset => { if (reset) loadAgents(); }, failure => setError(message(failure)))}>Reset agent actions</button>
        <button onClick={() => void guarded(async () => setSettings(await api.chooseGit()))}>Choose Git executable</button>
        <button className="primary" onClick={() => setShowSettings(false)}>Done</button></div>
    </Modal>}
    {tagCommit && active && <TagEditor active={active} commit={tagCommit} busy={busy} error={error}
      run={run} close={() => setTagCommit(undefined)} />}
    {showRemotes && active && <Modal title="Remotes" onCancel={() => setShowRemotes(false)}>
      <div className="manage-list">{active.remotes.map(remote => <div key={remote.name}>
        <span><strong>{remote.name}</strong><small>Fetch · {remote.fetch}</small><small>Push · {remote.push}</small></span>
        <button disabled={busy} onClick={() => {
          setShowRemotes(false);
          setForm({ title: 'Edit remote URL', fields: [
            { label: 'URL type', options: [{ name: 'Fetch / default push', value: 'fetch' }, { name: 'Push only', value: 'push' }] },
            { label: 'New remote URL' },
          ], submit: ([type, url]) => run({ name: type === 'push' ? 'editPushRemote' : 'editRemote', value: remote.name, secondary: url }) });
        }}>Edit</button>
        <button disabled={busy} onClick={() => {
          setShowRemotes(false); setForm({ title: 'Remove remote ' + remote.name + '?', fields: [],
            button: 'Remove remote', submit: () => run({ name: 'removeRemote', value: remote.name }) });
        }}>Remove</button>
      </div>)}</div>
      {!active.remotes.length && <p className="muted">No remotes configured.</p>}
      <div className="modal-actions"><button className="primary" disabled={busy} onClick={() => {
        setShowRemotes(false); ask('Add remote', 'addRemote', [{ label: 'Name', value: 'origin' }, { label: 'URL or local path' }]);
      }}><Plus size={15} /> Add remote</button></div>
    </Modal>}
    {ignoring && repo && <IgnoreDialog repo={repo} changes={ignoring} busy={busy} error={error}
      run={run} close={() => setIgnoring(undefined)} />}
    {showStashes && active && <Modal title="Stashes" onCancel={() => setShowStashes(false)}>
      <div className="manage-list">{active.stashes.map(stash => <div key={stash.id}>
        <span><strong>{stash.subject}</strong><small>{stash.id}</small></span>
        {(['stashApply', 'stashPop', 'stashDrop'] as const).map((name, index) =>
          <button key={name} disabled={busy} onClick={() => { setShowStashes(false); void run({ name, value: stash.id }); }}>{['Apply', 'Pop', 'Drop'][index]}</button>)}
      </div>)}</div>
      {!active.stashes.length && <p className="muted">No saved stashes.</p>}
      <div className="modal-actions"><button onClick={() => setShowStashes(false)}>Done</button></div>
    </Modal>}
    {prompts[0] && <CredentialModal key={prompts[0].id} prompt={prompts[0]} finish={answer => {
      void api.credential(prompts[0].id, answer).then(() => setPrompts(items => items.slice(1)), failure => setError(message(failure)));
    }} />}
    {confirmations[0] && <ConfirmationModal key={confirmations[0].id} prompt={confirmations[0]} finish={approved => {
      const { id } = confirmations[0];
      void api.confirm(id, approved).then(() => setConfirmations(items => items.filter(item => item.id !== id)),
        failure => setError(message(failure)));
    }} />}
  </div>;
}

const descriptionKey = 'history:description';
function useDescriptionToggle(): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState(() => {
    try { return localStorage.getItem(descriptionKey) === 'shown'; }
    catch { return false; }
  });
  function change(next: boolean) {
    setShow(next);
    try { localStorage.setItem(descriptionKey, next ? 'shown' : 'hidden'); }
    catch { /* Keep the choice for this session. */ }
  }
  return [show, change];
}

createRoot(document.getElementById('root')!).render(<ImageModeProvider><App /></ImageModeProvider>);
