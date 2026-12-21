import { useEffect, useMemo, useState } from 'react';
import type { Action, Change, IgnorePreview, IgnoreTarget } from '../shared';
import { ignoreSuggestions } from '../shared';
import { Modal } from './modal';

type Kind = 'file' | 'name' | 'extension' | 'folder' | 'custom';
const shown = 8;

function targetLabel(target: IgnoreTarget) {
  if (target.local) return 'Only on this computer (.git/info/exclude)';
  const name = target.folder ? target.path : '.gitignore in the repository root';
  return target.exists ? name : name + ' (new file)';
}

function List({ paths, total = paths.length }: { paths: string[]; total?: number }) {
  return <ul className="ignore-files">
    {paths.slice(0, shown).map(path => <li key={path}>{path}</li>)}
    {total > Math.min(shown, paths.length) && <li className="muted">… and {total - Math.min(shown, paths.length)} more</li>}
  </ul>;
}

export function IgnoreDialog({ repo, changes, busy, error, run, close }: {
  repo: string; changes: Change[]; busy: boolean; error: string;
  run: (action: Action, after?: () => void) => Promise<void>; close: () => void;
}) {
  const paths = useMemo(() => [...new Set(changes.map(change => change.path))], [changes]);
  const [targets, setTargets] = useState<IgnoreTarget[]>();
  const [target, setTarget] = useState('.gitignore');
  const [kind, setKind] = useState<Kind>('file');
  const [folder, setFolder] = useState(0);
  const [text, setText] = useState('');
  const [untrack, setUntrack] = useState(false);
  const [preview, setPreview] = useState<IgnorePreview>();
  const [problem, setProblem] = useState('');
  const base = targets?.find(item => item.path === target)?.folder ?? '';
  const suggestions = useMemo(() => ignoreSuggestions(paths, base), [paths, base]);
  const names = suggestions.name;
  const choices: { kind: Kind; label: string; patterns: string[] }[] = [
    { kind: 'file', label: paths.length === 1 ? 'This file' : 'These files', patterns: suggestions.file },
    { kind: 'name', label: names.length === 1 ? `Every file named ${names[0]}` : 'Every file with these names', patterns: names },
    ...suggestions.extension.length ? [{ kind: 'extension' as const, label: `Every ${suggestions.extension[0]} file`, patterns: suggestions.extension }] : [],
    ...suggestions.folders.length ? [{ kind: 'folder' as const, label: 'A folder', patterns: [suggestions.folders[Math.min(folder, suggestions.folders.length - 1)]] }] : [],
    { kind: 'custom', label: 'Custom pattern', patterns: [] },
  ];
  const patterns = text.split(/\r?\n/).filter(line => line.trim());

  useEffect(() => {
    let cancelled = false;
    void window.warden.ignoreTargets(repo, changes).then(result => { if (!cancelled) setTargets(result); },
      failure => { if (!cancelled) setProblem(failure instanceof Error ? failure.message : String(failure)); });
    return () => { cancelled = true; };
  }, [repo, changes]);

  // Regenerate the suggested patterns whenever the choice or the folder they are relative to changes.
  useEffect(() => {
    if (kind === 'custom') return;
    const choice = choices.find(item => item.kind === kind);
    if (!choice) { setKind('file'); return; }
    setText(choice.patterns.join('\n'));
  }, [kind, folder, suggestions]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setPreview(undefined);
    if (!targets || !patterns.length) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void window.warden.ignorePreview(repo, changes, { target, patterns, untrack: false }).then(result => {
        if (!cancelled) { setPreview(result); setProblem(''); }
      }, failure => {
        if (!cancelled) setProblem((failure instanceof Error ? failure.message : String(failure))
          .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
      });
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [repo, changes, targets, target, text]); // eslint-disable-line react-hooks/exhaustive-deps

  const adding = patterns.filter(pattern => !preview?.existing.includes(pattern));
  const willUntrack = untrack && !!preview?.tracked.length;
  const ready = !!preview && !problem && !busy && (adding.length > 0 || willUntrack);
  const title = paths.length === 1 ? `Ignore ${paths[0].slice(paths[0].lastIndexOf('/') + 1)}` : `Ignore ${paths.length} files`;

  function submit() {
    if (!ready) return;
    void run({ name: 'ignore', changes, ignore: { target, patterns, untrack: willUntrack } }, close);
  }

  return <Modal title={title} onCancel={close}>
    <form className="ignore-dialog" onSubmit={event => { event.preventDefault(); submit(); }}>
      <label>Save to<select value={target} disabled={!targets || busy} onChange={event => setTarget(event.target.value)}>
        {(targets ?? [{ path: '.gitignore', folder: '', exists: true }]).map(item =>
          <option key={item.path} value={item.path}>{targetLabel(item)}</option>)}
      </select></label>
      <fieldset disabled={busy}>
        <legend>Ignore</legend>
        {choices.map(choice => <div className="ignore-choice" key={choice.kind}>
          <label className="check"><input type="radio" name="ignore-kind" checked={kind === choice.kind}
            onChange={() => setKind(choice.kind)} /> {choice.label}</label>
          {choice.kind === 'folder' && kind === 'folder' && <select aria-label="Folder to ignore" value={folder}
            onChange={event => setFolder(Number(event.target.value))}>
            {suggestions.folders.map((item, index) => <option key={item} value={index}>{item}</option>)}
          </select>}
        </div>)}
      </fieldset>
      <label>Patterns to add<textarea className="ignore-patterns" rows={Math.min(6, Math.max(2, patterns.length + 1))}
        value={text} disabled={busy} spellCheck={false}
        onChange={event => { setText(event.target.value); setKind('custom'); }} /></label>
      <div className="ignore-preview" role="status" aria-live="polite">
        {problem ? null : !patterns.length ? <p className="muted">Enter a pattern.</p>
          : !preview ? <p className="muted">Checking which files match…</p> : <>
            {preview.hiddenCount ? <><p>Hides {preview.hiddenCount} untracked {preview.hiddenCount === 1 ? 'file' : 'files'}:</p>
              <List paths={preview.hidden} total={preview.hiddenCount} /></> : <p className="muted">Hides no untracked files.</p>}
            {!!preview.existing.length && <p className="muted">Already in this file: {preview.existing.join(', ')}</p>}
            {!!preview.unmatched.length && <><p className="ignore-warning">These selected files don’t match the patterns:</p>
              <List paths={preview.unmatched} /></>}
            {!!preview.tracked.length && <>
              <p className="ignore-warning">Git already tracks {preview.tracked.length === 1 ? 'this file' : 'these files'}, so
                ignoring alone won’t hide {preview.tracked.length === 1 ? 'it' : 'them'}:</p>
              <List paths={preview.tracked} />
              <label className="check"><input type="checkbox" checked={untrack} disabled={busy}
                onChange={event => setUntrack(event.target.checked)} /> Also stop tracking {preview.tracked.length === 1 ? 'it' : 'them'} (keeps the files on disk)</label>
            </>}
            {!!preview.otherTracked && <p className="muted">{preview.otherTracked} other tracked {preview.otherTracked === 1 ? 'file matches' : 'files match'} and
              will stay tracked.</p>}
          </>}
      </div>
      {(problem || error) && <p role="alert">{problem || error}</p>}
      <div className="modal-actions">
        <button type="button" onClick={close}>Cancel</button>
        <button className="primary" disabled={!ready}>{willUntrack ? 'Stop tracking and ignore' : 'Ignore'}</button>
      </div>
    </form>
  </Modal>;
}
