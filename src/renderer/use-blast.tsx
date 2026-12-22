import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Radar } from 'lucide-react';
import type { BlastLevel, BlastTarget, Change, Commit, Comparison, Hunk, Review, Snapshot } from '../shared';
import { blastLevels } from './blast';
import type { BlastChoice, BlastState } from './blast';
import type { useAgentRuns } from './agent-runs';
import { message } from './message';

export function useBlastRadius(active: Snapshot | undefined, mode: string, change: Change | undefined,
  review: Review | undefined, commit: Commit | undefined, comparison: [string, string] | undefined,
  latestRepo: RefObject<string | undefined>, { agentRuns, beginRun }: Pick<ReturnType<typeof useAgentRuns>, 'agentRuns' | 'beginRun'>) {
  const api = window.warden;
  const repo = active?.repo.id;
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
    const finish = beginRun(id, 'Blast radius');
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

  return { blastOpen, setBlastOpen, blastLevel, setBlastLevel, blastChoices, blastRemote, setBlastRemotes,
    blastHunkButton, openBlast, analyzeBlast, branchRisk, blastState: blastState?.key === blastKey ? blastState : undefined };
}
