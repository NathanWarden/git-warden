import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { Search, X } from 'lucide-react';
import type { Commit, HistorySearch, Review, Snapshot } from '../shared';
import type { FindState } from './find';
import { message } from './message';
import { startRead } from './read';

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

export function HistoryList({ commits, selected, select, path, clear, count, more, busy, query, setQuery, searchMode, setSearchMode }: {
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

interface SavedHistory {
  historyPath?: string; historyLimit: number; commit?: Commit; parent: number;
  comparison?: [string, string]; query: string; searchMode: SearchMode;
}

interface LoadedReview { key: string; review: Review }
export interface ShownHistory { history: Commit[]; loaded?: LoadedReview }

export function useHistory(active: Snapshot | undefined, mode: string,
  setFind: Dispatch<SetStateAction<FindState>>, setError: (error: string) => void) {
  const api = window.warden;
  const repo = active?.repo.id;
  const [history, setHistory] = useState<Commit[]>([]);
  const [historyPath, setHistoryPath] = useState<string>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(150);
  const [commit, setCommit] = useState<Commit>();
  const [loaded, setLoaded] = useState<LoadedReview>();
  const [parentChoice, chooseParent] = useState<{ id?: string; index: number }>({ index: 0 });
  const parent = parentChoice.id === commit?.id ? parentChoice.index : 0;
  const setParent = (index: number) => chooseParent({ id: commit?.id, index });
  const [comparison, setComparison] = useState<[string, string]>();
  const [query, setQuery] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('loaded');
  const [historyQuery, setHistoryQuery] = useState('');
  // The review belongs to these choices, so one for another commit or repository is never shown.
  const reviewKey = JSON.stringify([repo, commit?.id, comparison, parent]);
  const review = loaded?.key === reviewKey ? loaded.review : undefined;
  /** `shown` is what the tab last displayed. It stays up while the same reads run again. */
  function restoreHistory(saved?: SavedHistory, shown?: ShownHistory) {
    setHistoryPath(saved?.historyPath);
    setHistoryLimit(saved?.historyLimit ?? 150);
    setHistory(shown?.history ?? []);
    setCommit(saved?.commit);
    chooseParent({ id: saved?.commit?.id, index: saved?.parent ?? 0 });
    setComparison(saved?.comparison);
    setQuery(saved?.query ?? '');
    setSearchMode(saved?.searchMode ?? 'loaded');
    setHistoryQuery(saved?.query.trim() ?? '');
    setLoaded(shown?.loaded);
  }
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
    setHistoryLoading(true);
    return startRead(token => api.history(repo, historyPath, historyLimit, historySearch, token), items => {
      setHistory(items);
      if (!comparison) setCommit(existing => items.find(item => item.id === existing?.id) ?? items[0]);
    }, failure => setError(message(failure)), () => setHistoryLoading(false));
  }, [repo, Boolean(active), mode, historyPath, historyLimit, head, active?.branch, active?.refsVersion, historySearchKey]);

  const commitId = commit?.id;
  useEffect(() => {
    if (!repo || !active || mode !== 'history') return;
    if (!commitId && !comparison) return;
    const target = comparison?.[1] ?? commitId!;
    return startRead(token => api.review(repo, target, comparison?.[0], parent, token), review => {
      // Keep the same review while nothing changed, so its previews stay.
      setLoaded(previous => previous?.key === reviewKey && JSON.stringify(previous.review) === JSON.stringify(review)
        ? previous : { key: reviewKey, review });
    }, failure => { setLoaded(undefined); setError(message(failure)); });
  }, [repo, Boolean(active), mode, commitId, parent, comparison]);

  return { history, historyLoading, historyPath, setHistoryPath, historyLimit, setHistoryLimit,
    query, setQuery, searchMode, setSearchMode, commit, commitId, setCommit, parent, setParent,
    comparison, setComparison, review, restoreHistory, shownHistory: { history, loaded } };
}
