import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Radar } from 'lucide-react';
import type { BranchFocus, BranchReview, Snapshot } from '../shared';
import { message } from './message';
import { startRead } from './read';

const shortRef = (ref: string) => ref.replace(/^refs\/(?:heads|remotes)\//, '');
const storageKey = (active: Snapshot, branch: string) => 'branch-base:' + JSON.stringify([active.repo.common, branch]);

/** The base chosen for the checked out branch, remembered for each branch and shared by worktrees. Unset picks a main branch. */
export function useBranchBase(active: Snapshot | undefined) {
  const [bases, setBases] = useState<Record<string, string | undefined>>({});
  const key = active && storageKey(active, active.branch);
  let saved: string | null | undefined;
  if (key && !(key in bases)) {
    try { saved = localStorage.getItem(key); }
    catch { /* Storage may be unavailable. */ }
  }
  const chosen = key ? key in bases ? bases[key] : saved ?? undefined : undefined;
  function setBase(base?: string) {
    if (!key) return;
    setBases(values => ({ ...values, [key]: base }));
    try {
      if (base) localStorage.setItem(key, base);
      else localStorage.removeItem(key);
    } catch { /* Keep the choice for this session. */ }
  }
  // Return to a main branch once the chosen one is deleted.
  return [chosen && active?.refs.includes(chosen) ? chosen : undefined, setBase] as const;
}

export interface BranchState { repo: string; view?: BranchReview; error?: string }

export function useBranchReview(active: Snapshot | undefined, shown: boolean, base?: string, remote?: string, focus?: BranchFocus) {
  const [state, setState] = useState<BranchState>();
  const repo = active?.repo.id;
  const key = JSON.stringify([repo, active?.head, active?.branch, active?.upstream, active?.refsVersion, base, remote, focus]);
  useEffect(() => {
    if (!repo || !shown) return;
    return startRead(token => window.warden.branchReview(repo, { base, remote, focus }, token), view => {
      // Keep the same review while nothing changed, so previews and the reading position stay.
      setState(previous => previous?.repo === repo && JSON.stringify(previous.view) === JSON.stringify(view) ? previous : { repo, view });
    }, failure => setState({ repo, error: message(failure) }));
  }, [key, shown]);
  return [state?.repo === repo ? state : undefined, setState] as const;
}

/** A branch review to show again later, without the line it was opened at or an unchanged file that was added for it. */
export function withoutFocus(state: BranchState | undefined): BranchState | undefined {
  if (!state?.view?.review.focus) return state;
  const { focus: _focus, ...review } = state.view.review;
  return { ...state, view: { ...state.view, review: { ...review, changes: review.changes.filter(item => item.status !== '=') } } };
}

export function branchEmpty(state: BranchState | undefined): { title: string; detail?: string } {
  if (state?.error) return { title: 'Nothing to compare', detail: state.error };
  if (!state?.view) return { title: 'Loading branch…' };
  const { branch, base, onMain, commits } = state.view;
  if (commits) return { title: 'No file changes', detail: `The commits on ${branch} leave every file as it is on ${base.name}.` };
  return { title: 'No branch changes', detail: onMain
    ? `${branch} is the main branch. Switch to another branch to see everything it changes, or choose a different branch to compare with.`
    : `${branch} has no commits that aren’t on ${base.name}.` };
}

export function BranchHeader({ active, state, base, setBase, showCommits, blast, actions }: {
  active: Snapshot; state?: BranchState; base?: string; setBase: (base?: string) => void; showCommits: () => void; blast: () => void; actions?: ReactNode;
}) {
  const view = state?.view;
  const branch = active.branch === '(detached)' ? 'Detached HEAD' : active.branch;
  const refs = active.refs.filter(ref => /^refs\/(?:heads|remotes)\//.test(ref) && ref !== 'refs/heads/' + active.branch);
  return <div className="history-header branch-header">
    <div>
      <h2 title={branch}>{branch}</h2>
      <div className="history-meta">
        <label className="branch-base">Compared with
          <select value={base ?? ''} onChange={event => setBase(event.target.value || undefined)}>
            <option value="">{view && !base ? view.base.name + ' (automatic)' : 'Automatic'}</option>
            {refs.map(ref => <option key={ref} value={ref}>{shortRef(ref)}</option>)}
          </select></label>
        {view && <button className="description-toggle" title="Show the commits in History" onClick={showCommits}>
          {view.commits === 1 ? '1 commit' : view.commits.toLocaleString() + ' commits'}</button>}
      </div>
    </div>
    <div className="file-actions">
      <button disabled={!view?.commits} onClick={blast} title="Show what depends on this branch’s changes and how risky they are">
        <Radar size={15} /> Blast radius</button>
      {actions}
    </div>
  </div>;
}
