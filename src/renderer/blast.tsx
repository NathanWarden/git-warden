import { FileDiff, Radar, Sparkles } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import type { BlastLevel, BlastMeasure, BlastResult, BlastTarget, BlastView } from '../shared';
import { riskBand, riskBands } from '../shared';

/** One button of the level switcher. A choice without a target explains in `reason` why it is unavailable. */
export interface BlastChoice { level: BlastLevel; label: string; target?: BlastTarget; reason?: string }
export interface BlastState { key: string; view?: BlastView; error?: string; loading: boolean }

export const blastLevels: { level: BlastLevel; label: string }[] = [
  { level: 'hunk', label: 'Hunk' }, { level: 'file', label: 'File' }, { level: 'commit', label: 'Commit' },
  { level: 'branch', label: 'Branch' }, { level: 'working', label: 'Working changes' }, { level: 'range', label: 'Revisions' },
];

const count = (value: number) => value.toLocaleString();
/** A share of the codebase as a percentage, keeping small shares visible instead of rounding them to zero. */
export function percent(part: number, total: number): string {
  if (!total) return '—';
  const value = Math.min(100, (part / total) * 100);
  if (value > 0 && value < 0.1) return '<0.1%';
  return (value >= 10 ? Math.round(value) : Math.round(value * 10) / 10) + '%';
}
export function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${Math.round(value / 1024)} KB`;
  if (value < 1024 ** 3) return `${Math.round(value / 1024 ** 2 * 10) / 10} MB`;
  return `${Math.round(value / 1024 ** 3 * 10) / 10} GB`;
}
function ago(time: number) {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
}

/**
 * The whole codebase as a circle. The solid core is the share of lines the change touches and the halo is the share
 * it reaches through the files that depend on it. Areas, not radii, match the shares, with a minimum size so a small
 * change stays visible.
 */
export function BlastRing({ measure, result, size = 220 }: { measure?: BlastMeasure; result?: BlastResult; size?: number }) {
  const center = size / 2, outer = center - 4;
  const share = (lines: number) => measure?.totalLines ? Math.min(1, lines / measure.totalLines) : 0;
  const core = measure ? Math.max(3, outer * Math.sqrt(share(measure.changedLines))) : 0;
  const halo = result ? Math.min(outer, Math.max(core + 4, outer * Math.sqrt(share(result.reachLines)))) : 0;
  const band = result ? 'risk-' + riskBand(result.risk) : 'risk-none';
  return <svg className={'blast-ring ' + band} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
    aria-label={measure ? `Changes ${percent(measure.changedLines, measure.totalLines)} of the codebase` +
      (result ? `, reaches ${percent(result.reachLines, measure.totalLines)}, risk ${result.risk}` : '') : 'Not measured'}>
    <circle className="blast-codebase" cx={center} cy={center} r={outer} />
    {halo > 0 && <circle className="blast-halo" cx={center} cy={center} r={halo} />}
    {core > 0 && <circle className="blast-core" cx={center} cy={center} r={core} />}
  </svg>;
}

/**
 * The tabs at the bottom of the review pane: Diff shows the selected change, Blast radius shows how far it reaches in
 * the same space. The Blast radius tab carries the branch's risk color.
 */
export function ReviewTabs({ blast, show, risk }: { blast: boolean; show: (blast: boolean) => void; risk?: number }) {
  const band = risk === undefined ? undefined : riskBand(risk);
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? false : event.key === 'End' ? true : !blast;
    show(next);
    event.currentTarget.querySelectorAll('button')[next ? 1 : 0]?.focus();
  }
  return <div className="review-tabs" role="tablist" aria-label="Review views" onKeyDown={keyboard}>
    <button role="tab" id="review-tab-diff" aria-controls="review-diff" aria-selected={!blast} tabIndex={blast ? -1 : 0}
      onClick={() => show(false)}><FileDiff size={15} /> Diff</button>
    <button role="tab" id="review-tab-blast" aria-controls="review-blast" aria-selected={blast} tabIndex={blast ? 0 : -1}
      className={band === undefined ? undefined : 'risk-' + band} onClick={() => show(true)}>
      <Radar size={15} /> Blast radius<span className="blast-dot" aria-hidden="true" /></button>
  </div>;
}

export function BlastPanel({ choices, level, choose, state, running, agentFound, analyze, remotes, remote, base, compareWith }: {
  choices: BlastChoice[]; level: BlastLevel; choose: (level: BlastLevel) => void; state?: BlastState;
  running: boolean; agentFound: boolean; analyze: () => void;
  /** The remote whose main branch the Branch level compares with. Undefined follows the tracked remote. */
  remotes: string[]; remote?: string;
  /** The name of the branch chosen in the Branch tab, which takes the place of a remote. */
  base?: string; compareWith: (remote?: string) => void;
}) {
  const choice = choices.find(item => item.level === level);
  const view = state?.view;
  const measure = view?.measure;
  const result = view?.result;
  const band = result ? riskBand(result.risk) : undefined;
  const blocker = !choice?.target ? choice?.reason : running ? 'An agent action is already running.'
    : !agentFound ? 'No agent was found. Choose one in Settings.' : state?.error ? state.error : undefined;
  return <section className="blast-panel" aria-label="Blast radius">
    <div className="blast-head">
      <strong><Radar size={17} /> Blast radius</strong>
      <div className="segmented" role="group" aria-label="What to measure">
        {choices.map(item => <button key={item.level} aria-pressed={item.level === level} disabled={!item.target}
          title={item.target ? undefined : item.reason} onClick={() => choose(item.level)}>{item.label}</button>)}
      </div>
      {level === 'branch' && (remotes.length > 1 || base) && <label className="blast-compare">Compare with
        <select value={base ? 'base' : remote ? 'remote:' + remote : ''}
          onChange={event => compareWith(event.target.value.replace(/^remote:/, '') || undefined)}>
          {base && <option value="base">{base}</option>}
          <option value="">Automatic</option>
          {remotes.map(name => <option key={name} value={'remote:' + name}>{name}</option>)}
        </select></label>}
    </div>
    {!choice?.target ? <p className="blast-note">{choice?.reason}</p> : state?.error ? <p className="blast-note" role="alert">{state.error}</p> :
      !measure ? <p className="blast-note">Measuring…</p> : <div className="blast-body">
        <BlastRing measure={measure} result={result} size={260} />
        <div className="blast-facts">
          <p className="blast-scope" title={measure.scope}>{measure.scope.charAt(0).toUpperCase() + measure.scope.slice(1)}</p>
          {result && band !== undefined ? <div className="blast-score">
            <span>Risk {result.risk}</span><span className={'risk-badge risk-' + band}>{riskBands[band]}</span>
          </div> : <p className="blast-note">Not analyzed yet. Analyze to see what depends on this change and how risky it is.</p>}
          <dl>
            <dt>Changed directly</dt><dd>{percent(measure.changedLines, measure.totalLines)} · {count(measure.changedLines)} lines</dd>
            {result && <><dt>Reaches, with dependents</dt><dd>{percent(result.reachLines, measure.totalLines)} · {count(result.reachLines)} lines</dd></>}
            <dt>Files</dt><dd>{count(measure.changedFiles)} changed{result ? ` · ${count(result.reachFiles)} reached` : ''} · {count(measure.totalFiles)} in the codebase</dd>
          </dl>
          {result?.summary && <p className="blast-summary">{result.summary}</p>}
          {!!result?.reasons.length && <ul className="blast-reasons">{result.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>}
          {!!result?.dependents.length && <details className="blast-dependents">
            <summary>{result.dependents.length === 1 ? '1 dependent file' : `${result.dependents.length} dependent files`}</summary>
            <ul>{result.dependents.map(item => <li key={item.path}><code>{item.path}</code>{item.reason && <span> · {item.reason}</span>}</li>)}</ul>
          </details>}
          <div className="blast-actions">
            <button className={result ? '' : 'primary'} disabled={Boolean(blocker)} title={blocker} onClick={analyze}>
              <Sparkles size={15} /> {result ? 'Analyze again' : 'Analyze'}</button>
            <small>{result ? `${result.agent} · ${ago(result.createdAt)} · ` : ''}
              Cache {view.cache.entries === 1 ? '1 graph' : `${view.cache.entries} graphs`} · {bytes(view.cache.bytes)} of {bytes(view.cache.limit)}</small>
          </div>
        </div>
      </div>}
    <p className="blast-legend">{riskBands.map((name, index) => <span key={name}><span className={'blast-dot risk-' + index} aria-hidden="true" />
      {name} {index * 20}–{index === riskBands.length - 1 ? 100 : index * 20 + 19}</span>)}
      <span>Solid: changed lines · Halo: files that depend on them</span></p>
  </section>;
}
