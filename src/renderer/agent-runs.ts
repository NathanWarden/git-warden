import { useCallback, useEffect, useState } from 'react';
import type { AgentCatalog, AgentResult } from '../shared';
import type { AgentRunView } from './agent';
import { message } from './message';

export function useAgentRuns(setError: (error: string) => void) {
  const api = window.warden;
  const [agentCatalog, setAgentCatalog] = useState<AgentCatalog>();
  const [agentRuns, setAgentRuns] = useState<Record<string, AgentRunView>>({});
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

  function beginRun(id: string, name: string) {
    setAgentRuns(runs => ({ ...runs, [id]: { name, steps: [], log: '' } }));
    return (result: AgentResult) => setAgentRuns(runs =>
      runs[id] ? { ...runs, [id]: { ...runs[id], result } } : runs);
  }
  function dismissRun(id: string) {
    setAgentRuns(runs => {
      const next = { ...runs };
      delete next[id];
      return next;
    });
  }
  return { agentCatalog, loadAgents, agentRuns, beginRun, dismissRun };
}
