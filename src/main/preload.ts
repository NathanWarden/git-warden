import { contextBridge, ipcRenderer } from 'electron';
import type { Warden } from '../shared';

function subscribe<T>(channel: string, callback: (value: T) => void) {
  const listener = (_event: unknown, value: T) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: Warden = {
  settings: () => ipcRenderer.invoke('settings'),
  workspace: () => ipcRenderer.invoke('workspace'),
  saveWorkspace: workspace => ipcRenderer.invoke('saveWorkspace', workspace),
  restoreTab: path => ipcRenderer.invoke('restoreTab', path),
  theme: value => ipcRenderer.invoke('theme', value),
  chooseGit: () => ipcRenderer.invoke('chooseGit'),
  directory: () => ipcRenderer.invoke('directory'),
  open: (...args) => ipcRenderer.invoke('open', ...args),
  hasOpenRequest: () => ipcRenderer.invoke('hasOpenRequest'),
  takeOpenRequest: () => ipcRenderer.invoke('takeOpenRequest'),
  finishOpenRequest: error => ipcRenderer.invoke('finishOpenRequest', error),
  onOpenRequest: callback => subscribe('openRequest', callback),
  close: id => ipcRenderer.invoke('close', id),
  worktrees: id => ipcRenderer.invoke('worktrees', id),
  createWorktree: (id, input) => ipcRenderer.invoke('createWorktree', id, input),
  inspectRemoval: (id, path) => ipcRenderer.invoke('inspectRemoval', id, path),
  removeWorktree: (id, preview, deleteBranch) => ipcRenderer.invoke('removeWorktree', id, preview, deleteBranch),
  changeCount: (id, path) => ipcRenderer.invoke('changeCount', id, path),
  switchWorktree: (id, path) => ipcRenderer.invoke('switchWorktree', id, path),
  snapshot: id => ipcRenderer.invoke('snapshot', id),
  commitTags: (id, commit) => ipcRenderer.invoke('commitTags', id, commit),
  tagStatus: (...args) => ipcRenderer.invoke('tagStatus', ...args),
  cancelRead: token => ipcRenderer.invoke('cancelRead', token),
  diff: (...args) => ipcRenderer.invoke('diff', ...args),
  branchReview: (...args) => ipcRenderer.invoke('branchReview', ...args),
  history: (...args) => ipcRenderer.invoke('history', ...args),
  review: (...args) => ipcRenderer.invoke('review', ...args),
  searchChanges: (...args) => ipcRenderer.invoke('searchChanges', ...args),
  conflict: (...args) => ipcRenderer.invoke('conflict', ...args),
  ignoreTargets: (...args) => ipcRenderer.invoke('ignoreTargets', ...args),
  ignorePreview: (...args) => ipcRenderer.invoke('ignorePreview', ...args),
  action: (...args) => ipcRenderer.invoke('action', ...args),
  credential: (...args) => ipcRenderer.invoke('credential', ...args),
  confirm: (...args) => ipcRenderer.invoke('confirmation', ...args),
  onRefresh: callback => subscribe('refresh', callback),
  onProgress: callback => subscribe('progress', callback),
  onCredential: callback => subscribe('credentialPrompt', callback),
  onConfirmation: callback => subscribe('confirmationPrompt', callback),
  agentActions: () => ipcRenderer.invoke('agentActions'),
  chooseAgent: agent => ipcRenderer.invoke('chooseAgent', agent),
  editAgentActions: () => ipcRenderer.invoke('editAgentActions'),
  resetAgentActions: () => ipcRenderer.invoke('resetAgentActions'),
  runAgentAction: (...args) => ipcRenderer.invoke('runAgentAction', ...args),
  cancelAgentAction: id => ipcRenderer.invoke('cancelAgentAction', id),
  undoAgentAction: id => ipcRenderer.invoke('undoAgentAction', id),
  onAgentEvent: callback => subscribe('agentEvent', callback),
  branchRisk: (...args) => ipcRenderer.invoke('branchRisk', ...args),
  blastRadius: (...args) => ipcRenderer.invoke('blastRadius', ...args),
  analyzeBlastRadius: (...args) => ipcRenderer.invoke('analyzeBlastRadius', ...args),
};
contextBridge.exposeInMainWorld('warden', api);
