import { useLayoutEffect, useRef } from 'react';
import { ChevronDown, Sparkles, Square, Undo2, X } from 'lucide-react';
import type { AgentAction, AgentCatalog, AgentContext, AgentInputs, AgentResult, Change, Conflict, Hunk, Snapshot } from '../shared';
import { agentBlocker, conflictRegions, usesRemote } from '../shared';
import { remoteHint, useOptionKey } from './remotes';

/** What the renderer shows about the latest agent action in one repository. */
export interface AgentRunView { name: string; steps: string[]; log: string; result?: AgentResult }

export function agentActions(catalog: AgentCatalog | undefined, context: AgentContext) {
  return catalog?.actions.filter(action => action.contexts.includes(context)) ?? [];
}

function closeMenu(element: HTMLElement) {
  element.closest('details')?.removeAttribute('open');
}

export function AgentMenu({ catalog, snapshot, running, reload, start, chooseRemote, edit }: {
  catalog?: AgentCatalog; snapshot: Snapshot; running: boolean;
  reload: () => void; start: (action: AgentAction) => void; chooseRemote: (action: AgentAction) => void; edit: () => void;
}) {
  const held = useOptionKey();
  const agent = catalog?.agents.find(item => item.id === catalog.agent);
  return <details className="menu agent-menu" onToggle={event => { if (event.currentTarget.open) reload(); }}>
    <summary><Sparkles size={16} />Agent<ChevronDown size={14} /></summary>
    <div className="popover">
      {catalog?.error && <p className="agent-error" role="alert">{catalog.error}</p>}
      {agentActions(catalog, 'menu').map(action => {
        const blocker = running ? 'An agent action is already running.' : agentBlocker(action, snapshot);
        const canChoose = usesRemote(action) && snapshot.remotes.length > 0;
        return <button key={action.name} disabled={Boolean(blocker)} title={blocker ?? (canChoose ? remoteHint : undefined)}
          data-alternate={held && canChoose && !blocker || undefined}
          onClick={event => {
            closeMenu(event.currentTarget);
            if (event.altKey && canChoose) chooseRemote(action); else start(action);
          }}>
          <span><strong>{action.name}</strong>{action.description && <small>{blocker ?? action.description}</small>}</span>
        </button>;
      })}
      {catalog && !catalog.error && !agentActions(catalog, 'menu').length && <p className="agent-note">No actions in the menu.</p>}
      <hr />
      <button onClick={event => { closeMenu(event.currentTarget); edit(); }}>Edit actions…</button>
      {agent && (agent.installed ? <p className="agent-note">Runs {agent.name}. Change the agent in Settings.</p>
        : <p className="agent-error">{catalog?.agents.some(item => item.installed)
          ? `${agent.name} was not found. Choose another agent in Settings.`
          : `No agent was found. Install ${catalog?.agents.map(item => item.name).join(' or ')}, or edit the actions.`}</p>)}
    </div>
  </details>;
}

/** Explains which agent runs and whether Git Warden can find it. */
export function AgentStatus({ catalog }: { catalog: AgentCatalog }) {
  const agent = catalog.agents.find(item => item.id === catalog.agent);
  if (!agent) return null;
  if (!catalog.agents.some(item => item.installed)) {
    return <p className="agent-error">No agent was found on your PATH. Install {catalog.agents.map(item => item.name).join(' or ')}, or edit the agent commands.</p>;
  }
  if (!agent.installed) return <p className="agent-error">{agent.name} was not found on your PATH.</p>;
  return <p className="muted agent-setting">{catalog.chosen ? `Actions run ${agent.name}.` : `Found ${agent.name}, so actions run it.`}</p>;
}

/** Whether any step of the action lets the agent change files. */
export const editsFiles = (action: AgentAction) => action.steps.some(step => 'agent' in step && step.mode === 'edit');

/** The values a hunk action receives: the file, the hunk as a diff, and its lines in the current file. */
export function hunkInputs(change: Change, hunk: Hunk): AgentInputs {
  const [, start = '1', count = '1'] = /\+(\d+)(?:,(\d+))?/.exec(hunk.header) ?? [];
  const first = Number(start), size = Number(count);
  return {
    file: change.path, hunk: [hunk.header, ...hunk.lines].join('\n'),
    hunkLines: size > 1 ? `${first}–${first + size - 1}` : String(first),
  };
}

const shorten = (text = '', limit = 60_000) => text.length > limit ? text.slice(0, limit) + '\n[Shortened to fit.]' : text;

/**
 * The values a conflict action receives: the conflicted sections of the working file with their line numbers, or
 * all three versions when the markers are gone.
 */
export function conflictInputs(change: Change, conflict: Conflict, working?: string): AgentInputs {
  const regions = conflictRegions(working ?? conflict.result.text ?? '');
  if (regions) return { file: change.path, hunk: 'Conflicted sections of the working file:\n' + shorten(regions.text), hunkLines: regions.lines };
  const side = (label: string, version: Conflict['base']) =>
    `${label}:\n` + (version.kind === 'text' ? shorten(version.text, 30_000) : version.kind === 'missing' ? '(file deleted)' : '(binary file)');
  return {
    file: change.path, hunkLines: 'all',
    hunk: [side('Common base', conflict.base), side('Current branch', conflict.current), side('Incoming change', conflict.incoming)].join('\n\n'),
  };
}

/** Buttons for actions shown in a context other than the Agent menu. */
export function AgentButtons({ catalog, context, snapshot, running, start, small, only, unavailable }: {
  catalog?: AgentCatalog; context: AgentContext; snapshot: Snapshot; running: boolean; start: (action: AgentAction) => void;
  small?: boolean; only?: (action: AgentAction) => boolean;
  /** Why every action here is disabled, when the view has nothing for them to work on. */
  unavailable?: string;
}) {
  return <>{agentActions(catalog, context).filter(action => only?.(action) ?? true).map(action => {
    const blocker = unavailable ?? (running ? 'An agent action is already running.' : agentBlocker(action, snapshot));
    return <button type="button" key={action.name} className={'agent-button' + (small ? ' small' : '')} disabled={Boolean(blocker)}
      title={blocker ?? action.description} onClick={() => start(action)}><Sparkles size={small ? 13 : 15} /> {action.name}</button>;
  })}</>;
}

export function AgentBar({ run, cancel, undo, dismiss }: {
  run: AgentRunView; cancel: () => void; undo: () => void; dismiss: () => void;
}) {
  const log = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const node = log.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [run.log]);
  const { result } = run;
  const status = result ? result.message : (run.steps.at(-1) ?? 'Starting') + '…';
  return <div className="agent-bar" data-status={result?.status ?? 'running'}>
    <div className="agent-summary">
      <Sparkles size={17} />
      <span role="status"><strong>{run.name}</strong> · {status}</span>
      {!result && <button onClick={cancel}><Square size={13} /> Cancel</button>}
      {result?.undo && <button onClick={undo}><Undo2 size={15} /> Undo</button>}
      {result && <button className="icon" aria-label="Dismiss agent result" title="Dismiss" onClick={dismiss}><X size={16} /></button>}
    </div>
    {result?.answer && <div className="agent-answer">{result.answer}</div>}
    {run.log && <details className="agent-log">
      <summary>Agent output</summary>
      <pre ref={log}>{run.log}</pre>
    </details>}
  </div>;
}
