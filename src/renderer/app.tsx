import { FileFilter, fileKey, FileList, isWorktreeFile, matchesFileFilter, useFileSelection } from './files';
import type { FileAction } from './files';
import { HistoryList, useHistory } from './history';
import type { ShownHistory } from './history';
import { message } from './message';
import { startRead } from './read';
import { coordinateRefresh, RecentViews, sameConflict, sameDiff } from './refresh';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Archive, ArrowDown, ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleHelp,
  Cloud, CloudDownload, FileDiff, FolderGit2, FolderOpen, GitBranch, GitCommitHorizontal, GitCompareArrows, GitMerge,
  History, Layers3, Plus, Radar, RefreshCw, Settings2, Sparkles, Tag, TriangleAlert, X,
} from 'lucide-react';
import type {
  Action, ActionName, AgentAction, AgentInputs, Change, Commit, Hunk, CommitTags, TagStatus, Confirmation, Conflict, Credentials, Diff, Settings, Snapshot, Theme, Version, Warden, WorktreeEntry, NewWorktree, Removal, Repository, BranchFocus, Requested,
} from '../shared';
import type { ImageView } from './review';
import { ConflictPane, Empty, ImageModeProvider, keepImages, ReviewPane, useTextMode } from './review';
import { CreateWorktree, RemoveWorktree, WorktreeMenu, forgetCount } from './worktrees';
import { RefList } from './refs';
import { optionKey, RemoteButton, useOptionKey } from './remotes';
import { RepositoryTabs } from './tabs';
import { SidebarResizer } from './sidebar';
import { Modal } from './modal';
import { IgnoreDialog } from './ignore';
import { AgentBar, AgentButtons, AgentMenu, AgentStatus, conflictInputs, editsFiles, hunkInputs } from './agent';
import { useAgentRuns } from './agent-runs';
import { BlastPanel, ReviewTabs } from './blast';
import { useBlastRadius } from './use-blast';
import { BranchHeader, branchEmpty, useBranchBase, useBranchReview, withoutFocus } from './branch';
import type { BranchState } from './branch';
import { closedFind, FindBar, HighlightProvider, Marked } from './find';
import type { FindState } from './find';
import { compile, conflictSegments, diffSegments, findMatches } from '../search';
import type { Segment } from '../search';
import type { RepositoryTab } from './tabs';
import { HistoryDiff, keepPreviews, useHistoryDiff } from './history-diff';
import type { HistoryNavigation, KeptPreviews, ReadingPosition } from './history-diff';
import './style.css';

declare global { interface Window { warden: Warden } }
const api = window.warden;
const initialSettings: Settings = { recent: [], theme: 'dark' };
type Mode = 'changes' | 'branch' | 'history';
type OpenMode = 'open' | 'init' | 'clone';
interface TabSession { tabs: RepositoryTab[]; activePath: string | null }

interface Field { label: string; options?: { name: string; value: string }[]; value?: string; optional?: boolean }
interface Form { title: string; fields: Field[]; submit: (values: string[]) => void | Promise<void>; button?: string }
const versionOrder = new Intl.Collator(undefined, { numeric: true });
const newestVersionFirst = (a: string, b: string) => versionOrder.compare(b, a);
const choices = (values: string[]) => values.map(value => ({ name: value.replace(/^refs\/(?:heads|tags|remotes)\//, ''), value }));

function ConfirmationModal({ prompt, drafts, finish }: {
  prompt: Confirmation; drafts: (owner: string) => string[]; finish: (approved: boolean, chosen?: string[]) => void;
}) {
  const [items] = useState(() => prompt.choices?.map(choice => {
    const lost = choice.worktree ? drafts(JSON.stringify([choice.worktree.path, choice.worktree.identity])) : [];
    return lost.length ? { ...choice, checked: false, details: [...choice.details, `Discards ${lost.join(' and ')}`] } : choice;
  }));
  const [chosen, setChosen] = useState(() => items?.filter(item => item.checked).map(item => item.id) ?? []);
  const defaultButton = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  return <Modal title={prompt.title} onCancel={() => finish(false)} initialFocus={defaultButton} descriptionId={descriptionId}>
    <p className="confirmation-detail" id={descriptionId}>{prompt.detail}</p>
    {items && <div className="confirmation-choices">{items.map(item => <label className="check" key={item.id}>
      <input type="checkbox" checked={chosen.includes(item.id)} onChange={event =>
        setChosen(event.target.checked ? [...chosen, item.id] : chosen.filter(id => id !== item.id))} />
      <span><strong>{item.label}</strong>{item.details.map(detail => <small key={detail}>{detail}</small>)}</span>
    </label>)}</div>}
    <div className="modal-actions">
      <button ref={prompt.enterConfirms ? undefined : defaultButton} onClick={() => finish(false)}>Cancel</button>
      <button className="primary" ref={prompt.enterConfirms ? defaultButton : undefined} disabled={items && !chosen.length}
        onClick={() => finish(true, items && chosen)}>{prompt.button}</button>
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

function Welcome({ settings, open, pick, busy }: {
  settings: Settings; open: (mode: OpenMode, path?: string) => void; pick: () => void; busy: boolean;
}) {
  return <main className="welcome">
    <div className="welcome-layout">
      <section className="welcome-main">
        <img className="welcome-mark" src="./icon.png" alt="" />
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

interface ShownDiff { key: string; diff: Diff }
interface ShownConflict { key: string; conflict: Conflict }
interface ShownTab {
  snapshot: Snapshot; diff?: ShownDiff; conflict?: ShownConflict; history: ShownHistory; branch?: BranchState; previews?: KeptPreviews;
}

const textOnly = (conflict: Conflict) => [conflict.base, conflict.current, conflict.incoming, conflict.result].every(version => !version.bytes);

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
  const [diff, setDiff] = useState<Diff>();
  const [conflict, setConflict] = useState<Conflict>();
  const [diffError, setDiffError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [working, setWorking] = useState(false);
  // The first moments of a worktree switch, when the window blocks clicks without dimming its buttons.
  const [quiet, setQuiet] = useState(false);
  const busy = working && !quiet;
  const [progress, setProgress] = useState('');
  const [openRequested, setOpenRequested] = useState(false);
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
  const { agentCatalog, loadAgents, agentRuns, beginRun, dismissRun } = useAgentRuns(setError);
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [amend, setAmend] = useState(false);
  const [find, setFind] = useState<FindState>(closedFind);
  const active = snapshot?.repo.id === repo ? snapshot : undefined;
  const { fileSelection, setFileSelection, movedFiles, selectFile, reconcile } = useFileSelection();
  const { history, historyLoading, historyPath, setHistoryPath, historyLimit, setHistoryLimit,
    query, setQuery, searchMode, setSearchMode, commit, commitId, setCommit, parent, setParent,
    comparison, setComparison, review: historyReview, restoreHistory, shownHistory } = useHistory(active, mode, setFind, setError);
  // The Branch and History tabs both review committed changes in one continuous diff.
  const reviewing = mode !== 'changes';
  const [branchBase, setBranchBase] = useBranchBase(active);
  // The remote whose main branch each repository is compared with, shared by its worktrees. Unset follows the tracked remote.
  const [baseRemotes, setBaseRemotes] = useState<Record<string, string | undefined>>({});
  const chosenRemote = active && baseRemotes[active.repo.common];
  const baseRemote = active?.remotes.some(item => item.name === chosenRemote) ? chosenRemote : undefined;
  const [focus, setFocus] = useState<BranchFocus>();
  const [requestedView, setRequestedView] = useState<NonNullable<Requested['view']> & { repo: string }>();
  const [branchReview, restoreBranch] = useBranchReview(active, mode === 'branch', branchBase, branchBase ? undefined : baseRemote, focus);
  const review = mode === 'branch' ? branchReview?.view?.review : historyReview;
  const [findQuery, setFindQuery] = useState('');
  /** The text in the file list's own filter. Unset while the filter is closed. */
  const [fileQuery, setFileQuery] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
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
  const view = { mode, selected, fileSelection, historyPath, historyLimit, commit, parent, comparison, query, searchMode, find, fileQuery, amend, head: snapshot?.head };
  const views = useRef(new RecentViews<typeof view>());
  /** What background tabs and worktrees last showed. Drawn on return while a refresh runs, so switching does not flash a loading message. */
  const lastShown = useRef(new RecentViews<ShownTab>(24));
  const [restoredDiff, setRestoredDiff] = useState<ShownDiff>();
  const [restoredConflict, setRestoredConflict] = useState<ShownConflict>();
  const [keptPreviews, setKeptPreviews] = useState<KeptPreviews>();
  const pendingSnapshot = useRef<Snapshot>(undefined);
  const request = useRef(0);
  const running = useRef(false);
  const latestRepo = useRef<string | undefined>(undefined);
  latestRepo.current = repo;
  const draftNow = useRef({ summary, body });
  draftNow.current = { summary, body };

  useLayoutEffect(() => {
    const saved = identity ? views.current.get(identity) : undefined;
    const shown = identity ? lastShown.current.get(identity) : undefined;
    const pending = pendingSnapshot.current?.repo.id === repo ? pendingSnapshot.current : undefined;
    setMode(saved?.mode ?? 'changes');
    setSelected(saved?.selected);
    setFileSelection(saved?.fileSelection ?? { keys: new Set(), version: 0 });
    restoreHistory(saved, shown?.history);
    restoreBranch(shown?.branch);
    setKeptPreviews(shown?.previews);
    setFind(saved?.find ?? closedFind);
    setFindQuery(saved?.find?.query ?? '');
    setFileQuery(saved?.fileQuery);
    const next = pending ?? shown?.snapshot;
    setAmend(Boolean(shown && saved?.amend && saved.head === next?.head));
    setFocus(undefined);
    setDiff(undefined);
    setRestoredDiff(shown?.diff);
    setRestoredConflict(shown?.conflict);
    setDiffError(undefined);
    setConflict(undefined);
    setSnapshot(next);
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
      const move = movedFiles.current;
      const data = pending?.repo.id === id ? pending : await api.snapshot(id);
      if (serial === request.current && id === latestRepo.current) {
        reconcile(id, data.changes, move);
        const key = JSON.stringify([id, data.repo.identity]);
        const saved = views.current.get(key);
        const shown = lastShown.current.delete(key);
        if (saved) {
          // A tab drawn from its last view already restored this, and it may have been changed since.
          if (!shown || saved.head !== data.head) setAmend(saved.amend && saved.head === data.head);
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
    const stopOpen = api.onOpenRequest(() => setOpenRequested(true));
    void api.hasOpenRequest().then(waiting => { if (waiting) setOpenRequested(true); });
    return () => { stopRefresh(); stopProgress(); stopCredential(); stopConfirmation(); stopOpen(); };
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

  /** Runs one operation at a time. A `quick` one only looks busy once it takes longer than usual. */
  const guarded = useCallback(async (operation: () => Promise<void>, quick = false) => {
    if (running.current) return;
    running.current = true;
    setWorking(true);
    setQuiet(quick);
    const slow = quick ? setTimeout(() => setQuiet(false), 300) : undefined;
    setError('');
    setProgress('');
    try { await operation(); }
    catch (failure) { setError(message(failure)); }
    finally { clearTimeout(slow); running.current = false; setWorking(false); setQuiet(false); setProgress(''); }
  }, []);

  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const allChanges = reviewing ? review?.changes ?? [] : active?.changes ?? [];
  const fileListShown = mode !== 'history';
  const nameFilter = fileListShown ? fileQuery?.trim() : undefined;
  const namedChanges = useMemo(() => nameFilter ? allChanges.filter(item => matchesFileFilter(item, nameFilter)) : allChanges,
    [allChanges, nameFilter]);
  const findOptions = { query: findQuery, caseSensitive: find.caseSensitive, regex: find.regex };
  const messageBody = mode === 'history' && !comparison && review?.message && review.message !== commit?.subject
    ? review.message.split('\n').slice(1).join('\n').trim() : '';
  const historyHeader = mode === 'history' && Boolean(commit || comparison);
  const headerMatches = useMemo(() => {
    const values: Segment[] = [];
    if (historyHeader && !comparison && commit) values.push({ id: 'subject', text: commit.subject || '(no subject)' });
    if (historyHeader && messageBody) values.push({ id: 'message', text: messageBody });
    return findMatches(values, findOptions);
  }, [historyHeader, comparison, commit, messageBody, findQuery, find.caseSensitive, find.regex]);
  const descriptionShown = Boolean(messageBody) && (showDescription || (find.open && headerMatches.segments.has('message')));
  const { source, scan, pending } = useHistoryDiff(repo, reviewing ? review : undefined, namedChanges,
    { ...findOptions, query: find.open ? findQuery : '' }, headerMatches, keptPreviews);
  const fileFilter = find.open && find.filterFiles && Boolean(findQuery) && !compile(findOptions).error;
  const searchComparison = reviewing ? review?.comparison : undefined;
  const fileSearchContext = JSON.stringify([repo, mode, searchComparison ?? null]);
  const fileSearchKey = JSON.stringify([fileSearchContext, revision, findQuery, find.caseSensitive, find.regex]);
  const [fileSearch, setFileSearch] = useState<{ context: string; key: string; keys?: Set<string>; error?: string }>();
  useEffect(() => {
    if (!fileFilter || !repo || !active || reviewing) return;
    const done = (value: { keys?: Set<string>; error?: string }) =>
      setFileSearch({ context: fileSearchContext, key: fileSearchKey, ...value });
    return startRead(token => api.searchChanges(repo, findOptions, searchComparison, token),
      matches => done({ keys: new Set(matches.map(fileKey)) }), failure => done({ error: message(failure) }));
  }, [fileFilter, fileSearchKey, Boolean(active)]);
  const fileResult = fileFilter && fileSearch?.context === fileSearchContext ? fileSearch : undefined;
  const fileKeys = fileResult?.keys;
  const matchedPaths = fileFilter && !pending ? scan?.paths : undefined;
  const changes = useMemo(() => fileKeys || matchedPaths ? namedChanges.filter(item => item.area === 'conflict' ||
    fileKeys?.has(fileKey(item)) || matchedPaths?.has(item.path) ||
    findMatches([{ id: 'path', text: item.path }, { id: 'old', text: item.oldPath ?? '' }], findOptions, 1).total > 0) : namedChanges,
    [namedChanges, fileKeys, matchedPaths, findQuery, find.caseSensitive, find.regex]);
  const fileStatus = fileFilter ? { shown: changes.length, total: allChanges.length,
    searching: reviewing ? pending : fileResult?.key !== fileSearchKey && !fileResult?.error, error: fileResult?.error } : undefined;
  const selectedFiles = changes.filter(item => fileSelection.keys.has(fileKey(item)));
  const currentKey = reviewing ? selected : fileSelection.current;
  const change = changes.find(item => fileKey(item) === currentKey) ?? selectedFiles[0] ?? changes[0];
  const selectionKey = change ? fileKey(change) : undefined;
  const changeSignature = JSON.stringify(change);
  const diffKey = JSON.stringify([identity, selectionKey]);
  const comparisonKey = JSON.stringify(review?.comparison);
  const imageKey = JSON.stringify([identity, mode, 'image', [selectionKey, comparisonKey]]);
  const imageView = imageViews.current.get(imageKey) ?? { wipe: 50 };
  const currentDiff = diff ?? (reviewing ? undefined : restoredDiff?.key === diffKey ? restoredDiff.diff : imageView.kept?.diff);
  const currentConflict = conflict ?? (restoredConflict?.key === diffKey ? restoredConflict.conflict : undefined);
  const readingKey = JSON.stringify([identity, comparisonKey]);
  const position = useMemo(() => {
    const saved = reading.current.get(readingKey) ?? { path: '', offset: 0 };
    if (comparisonKey) reading.current.set(readingKey, saved);
    return saved;
  }, [readingKey]);
  const idle = !working && !creating && !removal && !form && !ignoring && !tagCommit && !showSettings && !showRemotes && !showStashes && !prompts.length && !confirmations.length;
  const fileActionsAvailable = mode === 'changes' && Boolean(active) && idle;

  const { blastOpen, setBlastOpen, blastLevel, setBlastLevel, blastChoices,
    blastHunkButton, openBlast, analyzeBlast, branchRisk, blastState } =
    useBlastRadius(active, mode, change, review, commit, comparison, latestRepo, branchBase, baseRemote, { agentRuns, beginRun });

  useEffect(() => {
    if (reviewing || !repo || !active || !change) { setDiff(undefined); setConflict(undefined); setDiffError(undefined); return; }
    setDiffError(undefined);
    const failed = (failure: unknown) => setDiffError(message(failure));
    if (change.area === 'conflict') return startRead(token => api.conflict(repo, change, token), value => {
      setConflict(previous => {
        const shown = previous ?? currentConflict;
        return shown && sameConflict(shown, value) ? shown : value;
      });
      setRestoredConflict(undefined);
    }, failed);
    return startRead(token => api.diff(repo, change, undefined, token), value => {
      setDiff(previous => {
        const shown = previous ?? currentDiff;
        return shown && sameDiff(shown, value) ? shown : value;
      });
      setRestoredDiff(undefined);
    }, failed);
  }, [repo, revision, changeSignature, comparisonKey, mode]);

  useEffect(() => { setDiff(undefined); setConflict(undefined); }, [repo, selectionKey, comparisonKey]);
  const conflictKey = JSON.stringify([identity, change?.path]);
  function updateConflictDraft(draft?: { original: Conflict; text: string }) {
    setConflictDrafts(previous => {
      const next = new Map(previous);
      if (draft) next.set(conflictKey, draft);
      else next.delete(conflictKey);
      return next;
    });
  }
  const shownConflict = change?.area === 'conflict' ? currentConflict : undefined;
  const shownDiff = change && change.area !== 'conflict' && !diffError ? currentDiff : undefined;
  const segments = useMemo(() => !find.open || reviewing ? [] : shownConflict ? conflictSegments(shownConflict)
    : shownDiff?.kind === 'text' ? diffSegments(shownDiff.hunks) : [], [find.open, mode, shownConflict, shownDiff]);
  const localMatches = useMemo(() => findMatches(find.open ? segments : [], findOptions),
    [find.open, segments, findQuery, find.caseSensitive, find.regex]);
  const findResult = reviewing ? scan ? { ...headerMatches, total: scan.total, capped: scan.capped } : headerMatches : localMatches;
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
  const focusJump = useRef(false);
  /** Scrolls to the line the review was opened at, once it is drawn. */
  function revealLine() {
    if (!focusJump.current) return;
    const row = document.querySelector('.review-panel tr[data-target] .line-number');
    if (!row) return;
    focusJump.current = false;
    // The jump put the file at the top. Leave it there when its line already shows, so the sidebar names the right file.
    const { top, bottom } = row.getBoundingClientRect();
    const pane = row.closest('.history-diffs')!.getBoundingClientRect();
    if (top < pane.top || bottom > pane.bottom - 40) row.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
  useEffect(() => {
    if (!focus || source?.focus?.path !== focus.path || source.focus.line !== focus.line) return;
    focusJump.current = focus.line !== undefined;
    navigation.current?.jump(focus.path);
  }, [source, focus]);
  // The snapshot can arrive after the command's reply, so wait until the window shows the requested branch.
  useEffect(() => {
    if (!requestedView || active?.repo.id !== requestedView.repo || active.branch !== requestedView.branch) return;
    setRequestedView(undefined);
    setBlastOpen(false);
    setFind(closedFind);
    setFindQuery('');
    if (requestedView.base) setBranchBase(requestedView.base);
    switchMode('branch');
    setFocus(requestedView.focus && { ...requestedView.focus });
  }, [requestedView, active]);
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

  function openFileFilter() {
    setFileQuery(query => query ?? '');
    requestAnimationFrame(() => { fileInput.current?.focus(); fileInput.current?.select(); });
  }
  function updateFileFilter(value?: string) {
    setFileQuery(value);
    document.querySelector('.sidebar-scroll')?.scrollTo(0, 0);
  }
  function closeFileFilter() {
    updateFileFilter();
    // Return to the list, so the filter can be opened again from there.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.sidebar .file-row[aria-current=true], .sidebar-scroll .file-row')?.focus());
  }
  function openFirstFile() {
    const row = document.querySelector<HTMLElement>('.sidebar .file-row');
    row?.click();
    row?.focus();
  }

  const scrollTargets = '.sidebar-scroll,.history-list,.text-diff,.conflict-pane,.audio-review,#working-result';
  const scrollKey = (name: string) => JSON.stringify([identity, mode, name,
    name === 'sidebar-scroll' || name === 'history-list' ? null : [selectionKey, comparisonKey]]);
  // The preview has taken over what it kept by the time the file is read again.
  useEffect(() => { if (diff) imageView.kept = undefined; }, [diff, imageView]);
  useLayoutEffect(() => {
    if (currentDiff?.kind === 'image' || currentDiff?.svg) imageViews.current.set(imageKey, imageView);
  }, [currentDiff, imageKey, imageView]);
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
  }, [identity, Boolean(active), mode, history, selectionKey, comparisonKey, currentDiff, currentConflict]);

  function switchMode(next: Mode) {
    setFocus(undefined);
    setFileQuery(undefined);
    setSelected(undefined);
    setFileSelection(selection => ({ keys: new Set(), version: selection.version + 1 }));
    setMode(next);
  }

  function saveSession(next: TabSession) {
    const destination = next.tabs.find(tab => tab.path === next.activePath)?.repository;
    if (identity && destination?.id !== repo && active) {
      views.current.set(identity, {
        ...view,
        fileSelection: mode === 'changes' ? { ...fileSelection, current: selectionKey } : fileSelection,
        selected: reviewing ? selectionKey : selected,
      });
      // Images are kept with their view, up to a memory limit. Audio is not kept. A tab that is closing keeps nothing.
      if (next.tabs.some(tab => tab.repository?.common === active.repo.common)) {
        keepImages(imageViews.current);
        lastShown.current.set(identity, {
          snapshot: active, conflict: !diffError && shownConflict && textOnly(shownConflict) ? { key: diffKey, conflict: shownConflict } : undefined,
          diff: shownDiff?.kind === 'text' && !reviewing ? { key: diffKey, diff: shownDiff } : undefined,
          history: shownHistory, branch: withoutFocus(branchReview), previews: keepPreviews(source),
        });
      }
    }
    updateSession(next);
    const worktrees = Object.fromEntries(next.tabs.flatMap(tab => {
      const selected = tab.repository?.path ?? tab.selectedPath;
      return selected && selected !== tab.path ? [[tab.path, selected]] : [];
    }));
    return api.saveWorkspace({ paths: next.tabs.map(tab => tab.path), activePath: next.activePath, worktrees })
      .then(() => true, failure => { setError(message(failure)); return false; });
  }

  /** Reads what a worktree shows first, so the window can go straight from one worktree to the other. */
  async function prepareWorktree(opened: Repository) {
    const snapshot = await api.snapshot(opened.id);
    const key = JSON.stringify([opened.id, opened.identity]);
    const first = snapshot.changes[0];
    if (!lastShown.current.has(key) && first) {
      const token = crypto.randomUUID();
      const read = first.area === 'conflict' ? api.conflict(opened.id, first, token).then(conflict => ({ conflict, diff: undefined }))
        : api.diff(opened.id, first, undefined, token).then(diff => ({ diff, conflict: undefined }));
      const shown = await Promise.race([read.catch(() => undefined), new Promise<undefined>(resolve => setTimeout(resolve, 300))]);
      if (!shown) void api.cancelRead(token);
      const { diff, conflict } = shown ?? {};
      const owner = JSON.stringify([key, fileKey(first)]);
      if (diff?.kind === 'text' || (conflict && textOnly(conflict))) lastShown.current.set(key, {
        snapshot, diff: diff && { key: owner, diff }, conflict: conflict && { key: owner, conflict }, history: { history: [] },
      });
    }
    pendingSnapshot.current = snapshot;
  }

  async function activateWorktree(path: string) {
    if (!repo || !current) return;
    const opened = await api.switchWorktree(repo, path);
    if (!opened) return;
    try {
      await prepareWorktree(opened);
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
      setRemoval({ preview, drafts: worktreeDrafts(owner) });
    });
  }

  /** Names the unsaved work kept for a worktree, which `owner` identifies by path and identity. */
  function worktreeDrafts(owner: string) {
    const drafts = [];
    if (localStorage.getItem('commit:' + owner)) drafts.push('an unfinished commit message');
    if ([...conflictDrafts.keys()].some(key => JSON.parse(key)[0] === owner)) drafts.push('unfinished conflict edits');
    return drafts;
  }

  /** Drops everything the window saved for a worktree that was removed. */
  function forgetWorktree(common: string, { path, identity }: { path: string; identity: string }) {
    const owner = JSON.stringify([path, identity]);
    views.current.delete(owner);
    lastShown.current.delete(owner);
    for (const cache of [positions.current, imageViews.current, reading.current]) {
      for (const key of cache.keys()) if (JSON.parse(key)[0] === owner) cache.delete(key);
    }
    setConflictDrafts(previous => new Map([...previous].filter(([key]) => JSON.parse(key)[0] !== owner)));
    forgetCount(common, path);
    localStorage.removeItem('commit:' + owner);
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
      forgetWorktree(original.common, preview);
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
        if (command && !event.shiftKey && key === 'f') {
          event.preventDefault();
          // Focus in the file list filters files. From the filter, or anywhere else, find in the diff.
          if (fileListShown && target.closest('.sidebar-scroll')) openFileFilter();
          else openFind();
          return;
        }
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
      if (opened) await showRepository(opened, retryPath);
    });
  }

  /** Shows an opened repository in its tab, or in a new one. A tab holds one worktree of a repository at a time. */
  async function showRepository(opened: Repository, retryPath?: string) {
    const latest = sessionRef.current;
    const existing = latest.tabs.find(tab => tab.repository?.common === opened.common)
      ?? latest.tabs.find(tab => tab.path === opened.path);
    if (existing?.repository) {
      // The refresh after the switch reports a failure here.
      if (existing.repository.id !== opened.id) await prepareWorktree(opened).catch(() => {});
      const tabs = latest.tabs.filter(tab => tab === existing || tab.path !== retryPath)
        .map(tab => tab === existing ? { ...tab, repository: opened } : tab);
      await saveSession({ tabs, activePath: existing.path });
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
    await saveSession({ tabs, activePath });
    setSettings(await api.settings());
  }

  // A request from the git-warden command waits for saved tabs, the current operation and open dialogs.
  const canShowRequest = openRequested && idle && sessionReady && session.tabs.every(tab => tab.repository || tab.error);
  useEffect(() => {
    if (!canShowRequest) return;
    void guarded(async () => {
      try {
        const result = await api.takeOpenRequest();
        if (result?.repository) await showRepository(result.repository);
        if (result?.repository && result.view) setRequestedView({ repo: result.repository.id, ...result.view });
        await api.finishOpenRequest(result?.error);
        if (result?.error) throw new Error(result.error);
      } catch (failure) {
        await api.finishOpenRequest(message(failure));
        throw failure;
      } finally { setOpenRequested(await api.hasOpenRequest()); }
    });
  }, [canShowRequest]);

  function closeTab(path: string) {
    if (running.current) return;
    const latest = sessionRef.current;
    const tab = latest.tabs.find(item => item.path === path);
    if (!tab) return;
    const tabs = latest.tabs.filter(item => item !== tab);
    saveSession({ tabs, activePath: path === latest.activePath ? tabs.at(-1)?.path ?? null : latest.activePath });
    const id = tab.repository?.id ?? path;
    if (agentRuns[id]?.result && !agentRuns[id].result.undo) dismissRun(id);
    const owner = JSON.stringify([tab.repository?.id ?? path, tab.repository?.identity]);
    views.current.delete(owner);
    for (const [key, shown] of lastShown.current) {
      if (shown.snapshot.repo.common !== tab.repository?.common) continue;
      lastShown.current.delete(key);
      for (const [name, view] of imageViews.current) if (JSON.parse(name)[0] === key) view.kept = undefined;
    }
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
   * Single commits reuse the draft form. Grouped commits run in the main process against the staged snapshot.
   */
  function startAgent(action: AgentAction, inputs: AgentInputs = {}, commit: false | 'single' | 'grouped' = false) {
    if (!repo || (agentRuns[repo] && !agentRuns[repo].result)) return;
    if (action.input && inputs.input === undefined) {
      setForm({ title: action.name, fields: [{ label: action.input }], button: 'Ask agent',
        submit: ([input]) => startAgent(action, { ...inputs, input }, commit) });
      return;
    }
    const id = repo;
    const key = draftKey;
    const common = active?.repo.common;
    const finish = beginRun(id, action.name);
    void api.runAgentAction(id, action.name, inputs, commit === 'grouped').then(result => {
      finish(result);
      if (result.removed?.length && common) {
        for (const worktree of result.removed) forgetWorktree(common, worktree);
        void api.settings().then(setSettings, failure => setError(message(failure)));
      }
      if (!result.commitMessage) return;
      const [first, ...rest] = result.commitMessage.split('\n');
      const summary = first.trim();
      const empty = !draftNow.current.summary.trim() && !draftNow.current.body.trim();
      if (commit === 'single' && empty && latestRepo.current === id) {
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

  /** Runs a Branch tab action against the base chosen there, so the agent reads the same changes the tab shows. */
  function startBranchAgent(action: AgentAction) {
    startAgent(action, branchBase ? { baseRef: branchBase } : baseRemote ? { remote: baseRemote } : {});
  }

  function undoAgent() {
    if (!repo) return;
    const id = repo;
    void guarded(async () => {
      if (await api.undoAgentAction(id)) dismissRun(id);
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

  function saveCommit(grouped = false) {
    if (agentCommit && body.trim()) { setError('Add a summary, or clear the description to let the agent write the message.'); return; }
    const save = () => {
      if (agentCommit && messageWriter) { startAgent(messageWriter, {}, grouped ? 'grouped' : 'single'); return; }
      const value = [summary.trim(), body.trim()].filter(Boolean).join('\n\n');
      void run({ name: amend ? 'amend' : 'commit', value }, () => { updateDraft('', ''); setAmend(false); });
    };
    if (amend || staged) { save(); return; }
    // With nothing staged, Commit stages every change first, including untracked files.
    let ready = false;
    void run({ name: 'stage', changes: unstagedChanges }, () => { ready = true; }).then(() => { if (ready) save(); });
  }

  const counts = active?.changes.length ?? 0;
  // Which of the two filters left the file list empty.
  const noMatch = nameFilter && !namedChanges.length ? nameFilter : findQuery;
  const staged = active?.changes.filter(item => item.area === 'staged').length ?? 0;
  const unstagedChanges = active?.changes.filter(item => isWorktreeFile(item.area)) ?? [];
  // The files Commit includes: the staged ones, or every change when nothing is staged.
  const committing = staged || unstagedChanges.length;
  const conflicts = active?.changes.some(item => item.area === 'conflict');
  const branchChoices = choices(active?.branches ?? []);
  const refs = choices(active?.refs.filter(ref => ref !== 'refs/heads/' + active.branch) ?? []);
  const tags = refs.filter(ref => ref.value.startsWith('refs/tags/'));
  // The branch menu lists the default branch first, then the current one, and tags with the highest version first.
  const branchNames = useMemo(() => {
    const rank = (name: string) => name === active?.defaultBranch ? 0 : name === active?.branch ? 1 : 2;
    return [...active?.branches ?? []].sort((a, b) => rank(a) - rank(b));
  }, [active?.branches, active?.branch, active?.defaultBranch]);
  const remoteBranchNames = useMemo(() => (active?.refs ?? []).filter(ref => ref.startsWith('refs/remotes/'))
    .map(ref => ref.slice('refs/remotes/'.length)), [active?.refs]);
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
  const optionHeld = useOptionKey();
  const canGroup = agentCommit && committing > 1 && !body.trim() && !busy && !conflicts && !active?.operation && !agentRunning;
  const showGrouping = optionHeld && canGroup;
  const startAgentLatest = useRef(startAgent);
  startAgentLatest.current = startAgent;
  // Only actions that do not edit files make sense on a past revision. Kept stable so long reviews do not redraw.
  const historyHunkActions = useCallback((change: Change, hunk: Hunk) => active && <><AgentButtons catalog={agentCatalog}
    context="hunk" snapshot={active} running={agentRunning} small only={action => !editsFiles(action)}
    start={action => startAgentLatest.current(action, hunkInputs(change, hunk))} />{blastHunkButton(change, hunk)}</>, [agentCatalog, agentRunning, active]);


  const blockClicks = quiet && !prompts.length && !confirmations.length;
  return <div className="shell" aria-busy={working}
    onClickCapture={blockClicks ? event => { event.preventDefault(); event.stopPropagation(); } : undefined}>
    <header className="navbar">
      <button className="brand" title="Repository home" aria-label="Repository home" onClick={() => selectTab(null)}><img src="./icon.png" width={32} height={32} alt="" />Git Warden</button>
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
            choose={path => void guarded(async () => { await activateWorktree(path); }, true)}
            create={entries => { setCreationError(''); setCreating(entries); void refresh(active.repo.id); }}
            remove={inspectRemoval} />
          <details className="menu branch-menu" onToggle={event => setBranchMenuOpen(event.currentTarget.open)}>
            <summary title={active.branch === '(detached)' ? 'Detached HEAD' : active.branch}><GitBranch size={16} /><span className="menu-label" dir="rtl"><bdi>{active.branch === '(detached)' ? 'Detached HEAD' : active.branch}</bdi></span><ChevronDown size={14} /></summary>
            <div className="popover" onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.parentElement?.removeAttribute('open'); }}>
              {branchMenuOpen && <>
                <RefList title="Branches" noun="branch" icon={<GitBranch size={14} />} names={branchNames} current={active.branch}
                  disabled={busy} autoFocus describe={name => 'Switch to ' + name} choose={value => void run({ name: 'switch', value })} />
                {remoteBranchNames.length > 0 && <RefList title="Remote branches" noun="remote branch" icon={<Cloud size={14} />}
                  names={remoteBranchNames} disabled={busy} describe={name => `Switch to a local branch that tracks ${name}`}
                  choose={name => void run({ name: 'switchRemote', value: 'refs/remotes/' + name })} />}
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
          <AgentMenu catalog={agentCatalog} snapshot={active} running={agentRunning} reload={loadAgents}
            start={action => action.contexts.includes('branch') ? startBranchAgent(action) : startAgent(action)}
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
              <button aria-pressed={mode === 'branch'} title="Everything this branch changes, across all of its commits"
                onClick={() => switchMode('branch')}><GitCompareArrows size={16} /> Branch</button>
              <button aria-pressed={mode === 'history'} onClick={() => switchMode('history')}><History size={16} /> History</button>
            </div>
            {fileListShown && fileQuery !== undefined && <FileFilter query={fileQuery} update={updateFileFilter} input={fileInput}
              shown={namedChanges.length} total={allChanges.length} open={openFirstFile} close={closeFileFilter} />}
            {mode === 'changes' ? <>
              <div className="sidebar-scroll" tabIndex={-1}>
                {counts ? <FileList key={repo} changes={changes} current={selectionKey} selection={fileSelection.keys}
                  actionsAvailable={fileActionsAvailable} onSelect={selectFile} onAction={runFileAction} />
                  : <p className="sidebar-empty"><Check size={15} /> Working tree clean</p>}
                {counts > 0 && !changes.length && <p className="sidebar-empty">No files match “{noMatch}”</p>}
              </div>
              <div className="stash-bar"><button onClick={() => setShowStashes(true)}><Archive size={15} /> Stashes <span>{active.stashes.length}</span></button>
                <button className="icon" title="Stash changes" aria-label="Stash changes" disabled={busy || !counts || conflicts}
                  onClick={() => ask('Stash changes', 'stash', [{ label: 'Message (optional)', optional: true }])}><Plus size={16} /></button></div>
              <form className="commit-form" onSubmit={event => { event.preventDefault(); saveCommit(); }}>
                <label htmlFor="commit-summary">Commit changes</label>
                <input id="commit-summary" value={summary} onChange={event => updateDraft(event.target.value, body)}
                  placeholder={messageWriter && agentFound && !amend ? 'Summary (leave empty for the agent)' : 'Summary'} />
                <textarea aria-label="Commit description" value={body} onChange={event => updateDraft(summary, event.target.value)} placeholder="Description (optional)" rows={3} />
                <div className="agent-inline"><AgentButtons catalog={agentCatalog} context="commit" snapshot={active} running={agentRunning} start={startAgent} /></div>
                {active.head && <label className="check"><input type="checkbox" checked={amend} onChange={event => setAmend(event.target.checked)} /> Amend latest commit</label>}
                <button className="primary" disabled={busy || conflicts || Boolean(active.operation) ||
                  (!amend && (!committing || (!summary.trim() && !agentCommit))) || (agentCommit && agentRunning)}
                  data-alternate={showGrouping || undefined}
                  onClick={event => {
                    if (event.altKey && canGroup) { event.preventDefault(); saveCommit(true); }
                  }}
                  title={[!amend && !staged && committing ? 'Nothing is staged, so every change is staged and committed, including untracked files.' : '',
                    agentCommit && !showGrouping ? 'The agent writes the message, then Git Warden commits.' : '',
                    canGroup ? `Hold ${optionKey} to let the agent split independent changes into separate commits. Related files can stay in one commit.` : ''].filter(Boolean).join(' ') || undefined}>
                  {agentCommit ? <Sparkles size={17} /> : <GitCommitHorizontal size={17} />} {showGrouping
                    ? `Group ${staged ? '' : 'all '}${committing} files into commits`
                    : amend ? 'Amend commit' : committing
                    ? (staged || committing === 1 ? 'Commit ' : 'Commit all ') + committing + (committing === 1 ? ' file' : ' files') + (agentCommit ? ' with agent message' : '') : 'Commit'}
                </button>
              </form>
            </> : mode === 'branch' ? <div className="sidebar-scroll" tabIndex={-1}>
              {changes.length ? <FileList key={repo} changes={changes} current={selectionKey} selection={new Set(selectionKey ? [selectionKey] : [])}
                follow actionsAvailable={false} onSelect={item => { setBlastOpen(false); navigation.current?.jump(item.path); }} onAction={() => {}} />
                : <p className="sidebar-empty">{allChanges.length ? `No files match “${noMatch}”` : branchReview ? 'No changed files' : 'Loading branch…'}</p>}
            </div> : <>
              <button className="compare-button" disabled={!active.refs.length} onClick={compare}><GitCompareArrows size={16} /> Compare revisions</button>
              <HistoryList query={query} setQuery={setQuery} searchMode={searchMode} setSearchMode={setSearchMode} commits={history} selected={commitId} path={historyPath} busy={historyLoading} select={item => {
                setCommit(item); setComparison(undefined); setParent(0); setSelected(undefined);
              }} clear={() => { setHistoryPath(undefined); setCommit(undefined); }} count={historyLimit}
                more={() => setHistoryLimit(limit => Math.min(1000, limit + 150))} />
            </>}
            <SidebarResizer />
          </aside>
          <section className="review-panel" aria-label="Repository review"><HighlightProvider value={{ result: find.open ? findResult : undefined, active: findCurrent }}>
            {/* The Diff tab stays mounted while Blast radius shows, so its scroll position and previews are kept. */}
            <div className="review-view" id="review-diff" role="tabpanel" aria-labelledby="review-tab-diff" hidden={blastOpen}>
            {find.open && <FindBar state={find} update={setFind} result={findResult} active={findCurrent} step={stepFind}
              searchable={historyHeader || (reviewing && allChanges.length > 0) || segments.length > 0} pending={find.query !== findQuery}
              progress={pending ? (scan?.done ?? 0) + ' / ' + namedChanges.length + ' files scanned' : undefined} skipped={scan?.skipped} input={findInput} files={fileStatus}
              close={() => setFind(state => ({ ...state, open: false }))} />}
            {mode === 'branch' && <BranchHeader active={active} state={branchReview} base={branchBase} setBase={setBranchBase}
              showCommits={() => switchMode('history')} blast={() => openBlast('branch')}
              actions={<AgentButtons catalog={agentCatalog} context="branch" snapshot={active} running={agentRunning} start={startBranchAgent}
                unavailable={branchReview?.view?.commits ? undefined : 'There are no branch commits to send to the agent.'} />} />}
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
            {!change && mode === 'branch' && !allChanges.length ? <Empty {...branchEmpty(branchReview)} /> :
              !change ? <Empty title={allChanges.length ? 'No matching files' : mode === 'changes' ? 'Working tree clean' : review ? 'No file changes' : commit || comparison ? 'Loading revision…' : 'No commit selected'}
              detail={allChanges.length ? nameFilter && !namedChanges.length ? `No file name matches “${nameFilter}”. Close the file filter to see every file.` : 'No file name or change matches the search. Turn off file filtering to see every file.' : mode === 'changes' ? 'New changes will show up here as you work.' : undefined} />
              : change.area === 'conflict' ? <ConflictPane key={conflictKey} draft={conflictDrafts.get(conflictKey)} update={updateConflictDraft} change={change} conflict={currentConflict} operation={active.operation}
                busy={busy} onAction={value => void run(value, () => updateConflictDraft())} error={diffError}
                actions={working => currentConflict && <AgentButtons catalog={agentCatalog} context="conflict" snapshot={active}
                  running={agentRunning} start={action => startAgent(action, conflictInputs(change, currentConflict, working))} />} /> :
                source ? <HistoryDiff key={readingKey} source={source} changes={changes} position={position}
                  select={path => setSelected(fileKey({ area: 'history', path }))} navigation={navigation}
                  textMode={textMode} setTextMode={setTextMode} scan={find.open ? scan : undefined} active={findCurrent} views={imageViews.current}
                  hunkActions={historyHunkActions}
                  viewKey={path => JSON.stringify([identity, comparisonKey, path])} onRendered={() => { revealLine(); revealMatch(); }} /> :
                <ReviewPane key={imageKey} imageView={imageView} textMode={textMode} setTextMode={setTextMode} change={change} diff={currentDiff} busy={busy} error={diffError}
                  hunkActions={mode === 'changes' ? (hunk, _index) => <><AgentButtons catalog={agentCatalog} context="hunk" snapshot={active}
                    running={agentRunning} small start={action => startAgent(action, hunkInputs(change, hunk))}
                    only={action => !editsFiles(action) || change.area === 'unstaged' || change.area === 'untracked'} />{blastHunkButton(change, hunk)}</> : undefined}
                  fileHistory={mode === 'changes' ? fileHistory : undefined} onAction={value => void run(value)} />}
            </div>
            {blastOpen && <div className="review-view" id="review-blast" role="tabpanel" aria-labelledby="review-tab-blast">
              <BlastPanel choices={blastChoices} level={blastLevel} choose={setBlastLevel}
                state={blastState} running={agentRunning} agentFound={agentFound}
                analyze={analyzeBlast} remotes={active.remotes.map(item => item.name)} remote={baseRemote}
                base={branchBase?.replace(/^refs\/(?:heads|remotes)\//, '')}
                compareWith={remote => { setBranchBase(undefined); setBaseRemotes(chosen => ({ ...chosen, [active.repo.common]: remote })); }} /></div>}
            <ReviewTabs blast={blastOpen} show={setBlastOpen} risk={repo ? branchRisk[repo] : undefined} />
          </HighlightProvider></section>
        </main>
        {agentRun && <AgentBar run={agentRun} cancel={() => repo && void api.cancelAgentAction(repo)} undo={undoAgent}
          dismiss={() => repo && dismissRun(repo)} />}
      </>}
    <footer className="statusbar">
      <span>{active ? <><GitBranch size={14} /> {active.branch}</> : <><img src="./icon.png" width={16} height={16} alt="" /> Git Warden</>}</span>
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
    {confirmations[0] && <ConfirmationModal key={confirmations[0].id} prompt={confirmations[0]} drafts={worktreeDrafts} finish={(approved, chosen) => {
      const { id } = confirmations[0];
      void api.confirm(id, approved, chosen).then(() => setConfirmations(items => items.filter(item => item.id !== id)),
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
