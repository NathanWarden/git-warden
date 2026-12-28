import { createContext, useContext } from 'react';
import type { ReactNode, RefObject } from 'react';
import { ArrowDown, ArrowUp, CaseSensitive, ListFilter, Regex, Search, X } from 'lucide-react';
import type { FindOptions, FindResult } from '../search';
import { matchLimit } from '../search';

export interface FindState extends FindOptions { open: boolean; filterFiles?: boolean }
export const closedFind: FindState = { open: false, query: '', caseSensitive: false, regex: false, filterFiles: false };
export interface FileFilterStatus { shown: number; total: number; searching: boolean; error?: string }

interface Highlights {
  result?: FindResult; active: number;
  /** A line to mark, as [hunk, row]. A find match takes its place while there is one. */
  target?: [number, number];
}
const HighlightContext = createContext<Highlights>({ active: 0 });
/** The segment that holds the current match, as [hunk, row]. Both are NaN for text outside a diff. */
function useActiveSegment() {
  const { result, active, target } = useContext(HighlightContext);
  if (result && active >= 0) {
    for (const [id, match] of result.segments) {
      if (match.first <= active && active < match.first + match.ranges.length) return id.split(':').map(Number);
    }
  }
  return target ?? [NaN, NaN];
}

/** The row of `hunk` that the review was opened at, or -1. */
export function useTargetRow(hunk: number) {
  const { target } = useContext(HighlightContext);
  return target?.[0] === hunk ? target[1] : -1;
}

/** The hunk that holds the current match, or -1. */
export function useActiveHunk() {
  const [hunk] = useActiveSegment();
  return hunk >= 0 ? hunk : -1;
}

/** The row of `hunk` that holds the current match, or -1. */
export function useActiveRow(hunk: number) {
  const [current, row] = useActiveSegment();
  return current === hunk && row >= 0 ? row : -1;
}

export const HighlightProvider = HighlightContext.Provider;

/** Renders text with the find matches of one segment wrapped in <mark>. */
export function Marked({ id, text }: { id: string; text: string }) {
  const { result, active } = useContext(HighlightContext);
  const matches = result?.segments.get(id);
  if (!matches) return text;
  const parts: ReactNode[] = [];
  let offset = 0;
  matches.ranges.forEach(([start, end], index) => {
    if (start > offset) parts.push(text.slice(offset, start));
    const current = matches.first + index === active;
    parts.push(<mark key={index} className={current ? 'find-match find-current' : 'find-match'}>{text.slice(start, end)}</mark>);
    offset = end;
  });
  if (offset < text.length) parts.push(text.slice(offset));
  return parts;
}

function counter(result: FindResult, active: number, searchable: boolean) {
  if (!searchable) return 'No searchable text';
  if (result.error) return 'Invalid pattern';
  if (!result.total) return 'No results';
  return (active + 1).toLocaleString() + ' of ' + result.total.toLocaleString() + (result.capped ? '+' : '');
}

export function FindBar({ state, update, result, active, step, searchable, input, close, pending, files, progress, skipped }: {
  progress?: string; skipped?: number;
  files?: FileFilterStatus; pending: boolean; state: FindState; update: (next: FindState) => void; result: FindResult; active: number;
  step: (direction: 1 | -1) => void; searchable: boolean; input: RefObject<HTMLInputElement | null>; close: () => void;
}) {
  return <div className="find-bar" role="search" aria-label="Find in diff">
    <label className="search-box find-input"><Search size={15} />
      <input ref={input} aria-label="Find in diff" placeholder="Find in diff" value={state.query} spellCheck={false}
        aria-invalid={result.error ? true : undefined} aria-describedby={result.error ? 'find-error' : undefined}
        onChange={event => update({ ...state, query: event.target.value })}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
          else if (event.key === 'Escape') { event.preventDefault(); close(); }
        }} />
    </label>
    <div className="segmented">
      <button className="icon" aria-label="Match case" title="Match case" aria-pressed={state.caseSensitive}
        onClick={() => update({ ...state, caseSensitive: !state.caseSensitive })}><CaseSensitive size={16} /></button>
      <button className="icon" aria-label="Use regular expression" title="Use regular expression" aria-pressed={state.regex}
        onClick={() => update({ ...state, regex: !state.regex })}><Regex size={16} /></button>
      <button className="icon" aria-label="Only show files with matches" title="Only show files whose name or changes match"
        aria-pressed={Boolean(state.filterFiles)} onClick={() => update({ ...state, filterFiles: !state.filterFiles })}><ListFilter size={16} /></button>
    </div>
    <span className="find-count" role="status" title={result.capped ? 'Showing the first ' + matchLimit.toLocaleString() + ' matches' : undefined}>
      {progress && !result.total ? progress : state.query && !pending ? counter(result, active, searchable) : searchable ? '' : 'No searchable text'}
    </span>
    <div className="segmented">
      <button className="icon" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!result.total} onClick={() => step(-1)}><ArrowUp size={16} /></button>
      <button className="icon" aria-label="Next match" title="Next match (Enter)" disabled={!result.total} onClick={() => step(1)}><ArrowDown size={16} /></button>
    </div>
    {progress && result.total > 0 && <span className="find-count">{progress}</span>}
    {!!skipped && <span className="find-count">{skipped} skipped</span>}
    {files && <span className="find-count find-files" title={files.error}>
      {files.error ? 'File search failed' : files.searching ? 'Searching files…' : files.shown.toLocaleString() + ' of ' + files.total.toLocaleString() + ' files'}
    </span>}
    <button className="icon" aria-label="Close find" title="Close (Esc)" onClick={close}><X size={16} /></button>
    {result.error && <p className="find-error" id="find-error" role="alert">{result.error}</p>}
    {files?.error && <p className="find-error" role="alert">{files.error}</p>}
  </div>;
}
