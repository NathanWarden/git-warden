const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { Git } = require('../dist/git.cjs');
const { cleanMessage, defaultCatalog, fill, parseCatalog, runAgentAction } = require('../dist/agent.cjs');

const action = name => defaultCatalog.actions.find(item => item.name === name);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quote = value => JSON.stringify(value);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'warden-agent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  const other = join(root, 'other');
  git(root, 'init', '--bare', '-b', 'main', origin);
  for (const folder of [work, other]) {
    git(root, 'clone', '-q', origin, folder);
    git(folder, 'config', 'user.email', 'agent@example.test');
    git(folder, 'config', 'user.name', 'Agent Test');
    git(folder, 'config', 'core.autocrlf', 'false');
  }
  await writeFile(join(work, 'guide.md'), '# Guide\n\nStart at the lake.\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'Start the guide');
  git(work, 'push', '-q', 'origin', 'main');
  git(other, 'pull', '-q', 'origin', 'main');
  git(work, 'switch', '-qc', 'ridge');
  const tree = await new Git().open(work);
  // A stand-in agent: it records its prompt and, in edit mode, replaces conflicted files.
  const script = join(root, 'agent.cjs');
  await writeFile(script, `
    const { readFileSync, writeFileSync } = require('node:fs');
    const prompt = readFileSync(0, 'utf8');
    writeFileSync(${quote(join(root, 'prompt.txt'))}, prompt);
    if (process.env.WARDEN_TEST_GROUPS && process.argv[2] === 'read') console.log(process.env.WARDEN_TEST_GROUPS);
    else if (process.argv[2] === 'edit') {
      for (const match of prompt.matchAll(/^- (.+)$/gm)) writeFileSync(match[1], '# Guide\\n\\nClimb the ridge from the lake.\\n');
      console.log('Resolved the guide.');
    } else if (process.argv[2] === 'wait') setTimeout(() => {}, 30000);
    else console.log('\`\`\`\\nDescribe the ridge\\n\\nAdds the eastern approach.\\n\`\`\`');
  `);
  const agent = mode => `${quote(process.execPath)} ${quote(script)} ${mode}`;
  const run = (item, mode = 'edit', signal = new AbortController().signal, inputs = undefined, options = {}) => {
    const events = [];
    return runAgentAction({
      tree, action: item, signal, inputs, env: process.env, lock: operation => operation(),
      agent: { name: 'Test agent', edit: agent(mode), read: agent('read') },
      emit: (kind, text) => events.push([kind, text]),
      ...options,
    }).then(result => ({ ...result, events }));
  };
  const group = (groups, options) => run(action('Draft commit message'), 'edit', undefined, undefined, {
    grouped: true, env: { ...process.env, WARDEN_TEST_GROUPS: JSON.stringify(groups) }, ...options,
  });
  return { root, work, other, tree, run, group, prompt: () => readFile(join(root, 'prompt.txt'), 'utf8') };
}

test('the default actions file parses, and bad files name the problem', () => {
  const parsed = parseCatalog(JSON.stringify(defaultCatalog));
  assert.deepEqual(parsed.actions.map(item => item.name), ['Update from main', 'Resolve conflicts', 'Draft commit message', 'Explain hunk', 'Explain conflict', 'Revise hunk', 'Summarize branch', 'Blast radius']);
  assert.equal(parsed.agents.claude.name, 'Claude Code');
  assert.throws(() => parseCatalog('{'), /not valid JSON/);
  assert.throws(() => parseCatalog(JSON.stringify({ agents: {}, actions: [] })), /at least one agent/);
  const agents = defaultCatalog.agents;
  assert.throws(() => parseCatalog(JSON.stringify({ agents, actions: [{ name: 'Empty', steps: [] }] })), /Action "Empty" needs at least one step/);
  assert.throws(() => parseCatalog(JSON.stringify({ agents, actions: [{ name: 'Odd', steps: [{ agent: 'Hi', mode: 'write' }] }] })), /"mode" must be/);
  assert.throws(() => parseCatalog(JSON.stringify({ agents, actions: [{ name: 'A', steps: [{ git: ['status'] }] }, { name: 'A', steps: [{ git: ['status'] }] }] })), /listed twice/);
  assert.deepEqual(parseCatalog(JSON.stringify({ agents, actions: [{ name: 'Status', steps: [{ git: ['status'] }] }] })).actions[0].contexts, ['menu']);
});

test('templates fill known variables once and leave other braces alone', () => {
  assert.equal(fill('{remote}/{base} {json} {branch}', { remote: 'origin', base: 'main', branch: '{base}' }), 'origin/main {json} {base}');
  assert.equal(cleanMessage('Here you go:\n```text\nFix the map\n```\n'), 'Fix the map');
  assert.equal(cleanMessage('  Fix the map\r\n\r\nBody\n'), 'Fix the map\n\nBody');
});

test('Update from main merges cleanly without asking the agent', async t => {
  const { work, other, run } = await fixture(t);
  await writeFile(join(other, 'notes.md'), 'Bring water.\n');
  git(other, 'add', '.');
  git(other, 'commit', '-qm', 'Add notes');
  git(other, 'push', '-q', 'origin', 'main');
  const before = git(work, 'rev-parse', 'HEAD');
  const result = await run(action('Update from main'));
  assert.equal(result.status, 'done', result.message);
  assert.equal(result.message, 'Done.');
  assert.equal(result.backup, before);
  assert.equal(result.undo, true);
  assert.equal(git(work, 'rev-parse', 'HEAD'), git(work, 'rev-parse', 'origin/main'), 'fast-forwarded to origin/main');
  assert.deepEqual(result.events.filter(([kind]) => kind === 'step').map(([, text]) => text),
    ['git fetch origin main', 'git merge --no-edit origin/main', 'No conflicts, so the agent was not needed']);
});

test('Update from main uses a chosen remote and finds its main branch', async t => {
  const { root, work, other, run } = await fixture(t);
  const update = remote => run(action('Update from main'), 'edit', undefined, { remote });
  const steps = result => result.events.filter(([kind]) => kind === 'step').map(([, text]) => text).slice(0, 2);
  const project = join(root, 'project.git');
  git(root, 'init', '--bare', '-b', 'master', project);
  git(work, 'remote', 'add', 'project', project);
  git(other, 'commit', '-q', '--allow-empty', '-m', 'Project work');
  git(other, 'push', '-q', project, 'main:master');
  // The remote has never been fetched, and the local and origin main branches have another name.
  const result = await update('project');
  assert.equal(result.status, 'done', result.message);
  assert.deepEqual(steps(result), ['git fetch project master', 'git merge --no-edit project/master']);
  assert.equal(git(work, 'rev-parse', 'HEAD'), git(other, 'rev-parse', 'HEAD'));
  assert.deepEqual(steps(await update('project')), steps(result), 'the fetched branch wins over the local main');
  assert.deepEqual(steps(await update('origin')), ['git fetch origin main', 'git merge --no-edit origin/main']);
  const missing = await update('missing');
  assert.equal(missing.status, 'failed');
  assert.equal(missing.message, 'Choose a configured remote.');
});

test('Update from main hands conflicts to the agent and leaves them for review', async t => {
  const { work, other, tree, run, prompt } = await fixture(t);
  await writeFile(join(work, 'guide.md'), '# Guide\n\nClimb the ridge.\n');
  git(work, 'commit', '-qam', 'Suggest the ridge');
  await writeFile(join(other, 'guide.md'), '# Guide\n\nStart at the lake shore.\n');
  git(other, 'commit', '-qam', 'Clarify the start');
  git(other, 'push', '-q', 'origin', 'main');
  const result = await run(action('Update from main'));
  assert.equal(result.status, 'done', result.message);
  assert.equal(result.message, 'The agent resolved 1 file. Review each one, stage it, then choose Continue.');
  assert.match(await prompt(), /Git stopped a merge into ridge with conflicts in these files:\n- guide\.md\n/);
  assert.equal(await readFile(join(work, 'guide.md'), 'utf8'), '# Guide\n\nClimb the ridge from the lake.\n');
  assert.equal((await tree.operation()).kind, 'merge');
  assert.ok((await tree.status()).changes.some(item => item.area === 'conflict' && item.path === 'guide.md'), 'left unstaged for review');
  assert.ok(result.events.some(([kind, text]) => kind === 'output' && text.includes('Resolved the guide.')));
});

test('actions refuse to run when the repository is not ready', async t => {
  const { work, run } = await fixture(t);
  await writeFile(join(work, 'guide.md'), 'Unsaved edit\n');
  assert.deepEqual(await run(action('Update from main')).then(({ status, message }) => ({ status, message })),
    { status: 'failed', message: 'Commit or stash your changes first.' });
  assert.equal((await run(action('Draft commit message'))).message, 'Stage some changes first.');
  assert.equal((await run(action('Resolve conflicts'))).message, 'There are no conflicted files.');
});

test('grouped commits preserve staged versions, renames and unrelated work', async t => {
  const { work, group, prompt } = await fixture(t);
  git(work, 'mv', 'guide.md', 'new guide.md');
  await writeFile(join(work, 'map.md'), 'staged map');
  git(work, 'add', 'map.md');
  await writeFile(join(work, 'map.md'), 'later edit');
  await writeFile(join(work, 'notes.md'), 'private notes');
  const result = await group([{ message: 'Rename guide', files: [2] }, { message: 'Add map', files: [1] }]);
  assert.equal(result.status, 'done', result.message);
  assert.match(await prompt(), /1\. "map.md"\n2\. "new guide.md"/);
  assert.equal(git(work, 'ls-tree', '--name-only', 'HEAD^'), 'new guide.md');
  assert.equal(git(work, 'show', 'HEAD:map.md'), 'staged map');
  assert.equal(git(work, 'status', '--porcelain'), 'M map.md\n?? notes.md');
});

test('grouping validates the whole plan before committing and allows one group', async t => {
  const { work, group } = await fixture(t);
  git(work, 'rm', 'guide.md');
  await writeFile(join(work, 'map.md'), 'map');
  git(work, 'add', 'map.md');
  const head = git(work, 'rev-parse', 'HEAD');
  for (const files of [[1], [1, 1], [1, 3]]) {
    assert.equal((await group([{ message: 'Replace guide', files }])).status, 'failed');
    assert.equal(git(work, 'rev-parse', 'HEAD'), head);
  }
  const plan = [{ message: 'Replace guide', files: [1, 2] }];
  const stale = await group(plan, { lock: operation => {
    git(work, 'restore', '--staged', 'map.md');
    return operation();
  } });
  assert.equal(stale.status, 'failed');
  assert.equal(git(work, 'rev-parse', 'HEAD'), head);
  git(work, 'add', 'map.md');
  assert.equal((await group(plan)).message, 'Created 1 commit.');
  assert.equal(git(work, 'status', '--porcelain'), '');
});

test('Draft commit message sends the staged diff and returns only the message', async t => {
  const { work, run, prompt } = await fixture(t);
  await writeFile(join(work, 'guide.md'), '# Guide\n\nClimb the eastern ridge.\n');
  git(work, 'add', 'guide.md');
  const result = await run(action('Draft commit message'));
  assert.equal(result.status, 'done', result.message);
  assert.equal(result.commitMessage, 'Describe the ridge\n\nAdds the eastern approach.');
  assert.equal(result.undo, false);
  const text = await prompt();
  assert.match(text, /\+Climb the eastern ridge\./);
  assert.match(text, /recent commit subjects:\nStart the guide\n/);
});

test('Summarize branch sends only the commits since the branch left its base', async t => {
  const { work, other, run, prompt } = await fixture(t);
  await writeFile(join(other, 'notes.md'), 'Later work on main.\n');
  git(other, 'add', '.');
  git(other, 'commit', '-qm', 'Add notes');
  git(other, 'push', '-q', 'origin', 'main');
  git(work, 'fetch', '-q');
  const summarize = inputs => run(action('Summarize branch'), 'edit', undefined, inputs);
  assert.equal((await summarize()).message, 'ridge has no commits that aren’t on origin/main.');
  await writeFile(join(work, 'guide.md'), '# Guide\n\nClimb the ridge.\n');
  git(work, 'commit', '-qam', 'Suggest the ridge', '-m', 'The lake path floods.');
  git(work, 'branch', 'release');
  await writeFile(join(work, 'map.md'), 'Ridge map\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'Add a map');
  await writeFile(join(work, 'guide.md'), 'Uncommitted edit\n');

  const result = await summarize();
  assert.deepEqual([result.status, result.message, result.undo], ['done', 'The agent replied.', false]);
  assert.match(result.answer, /Describe the ridge/);
  const text = await prompt();
  assert.match(text, /compared with origin\/main,/);
  assert.match(text, /oldest first:\n- Suggest the ridge\n  The lake path floods\.\n- Add a map\n\nAll changes/);
  assert.match(text, /\+Climb the ridge\.[\s\S]*\+Ridge map/);
  assert.doesNotMatch(text, /Later work on main|Uncommitted edit/);

  assert.equal((await summarize({ baseRef: 'refs/heads/release' })).status, 'done');
  const chosen = await prompt();
  assert.match(chosen, /compared with release,[\s\S]*oldest first:\n- Add a map\n/);
  assert.doesNotMatch(chosen, /Climb the ridge/);
});

test('a missing agent command and cancellation are reported', async t => {
  const { work, tree, run } = await fixture(t);
  await writeFile(join(work, 'guide.md'), 'Changed\n');
  git(work, 'add', 'guide.md');
  const step = { agent: 'Wait', mode: 'edit' };
  const missing = await runAgentAction({
    tree, action: { name: 'Missing', contexts: ['menu'], steps: [step] }, signal: new AbortController().signal,
    env: process.env, lock: operation => operation(), emit() {},
    agent: { name: 'Nobody', edit: 'warden-no-such-agent --go', read: 'warden-no-such-agent' },
  });
  assert.equal(missing.status, 'failed');
  if (process.platform !== 'win32') assert.match(missing.message, /agent command was not found: warden-no-such-agent/);
  const controller = new AbortController();
  const started = Date.now();
  setTimeout(() => controller.abort(), 300);
  const canceled = await run({ name: 'Wait', contexts: ['menu'], steps: [step] }, 'wait', controller.signal);
  assert.equal(canceled.status, 'canceled');
  assert.ok(Date.now() - started < 10000);
});

test('reads the program from agent commands', () => {
  const { commandProgram } = require('../dist/agent.cjs');
  assert.equal(commandProgram('claude -p --permission-mode acceptEdits'), 'claude');
  assert.equal(commandProgram('ELECTRON_RUN_AS_NODE=1 "/Applications/My Agent/agent" run'), '/Applications/My Agent/agent');
  assert.equal(commandProgram("  'codex' exec -"), 'codex');
  assert.equal(commandProgram('   '), undefined);
});

test('picks the agent chosen in Settings, else the first installed agent', async t => {
  const { pickAgent } = require('../dist/agent.cjs');
  const root = await mkdtemp(join(tmpdir(), 'warden-agents-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = 'warden-test-codex';
  const program = join(root, process.platform === 'win32' ? name + '.cmd' : name);
  await writeFile(program, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', { mode: 0o755 });
  const env = { ...process.env, PATH: root + (process.platform === 'win32' ? ';' : ':') + process.env.PATH };
  const agents = {
    claude: { name: 'Claude Code', edit: 'warden-no-such-claude -p', read: 'warden-no-such-claude -p' },
    codex: { name: 'Codex', edit: `${name} exec -`, read: `${name} exec -` },
  };
  assert.deepEqual(await pickAgent(agents, undefined, env), { agent: 'codex', chosen: false, installed: { claude: false, codex: true } });
  assert.equal((await pickAgent(agents, 'claude', env)).agent, 'claude', 'a choice in Settings wins even when not installed');
  assert.deepEqual(await pickAgent(agents, 'removed', env).then(({ agent, chosen }) => ({ agent, chosen })), { agent: 'codex', chosen: false });
  const none = { claude: agents.claude, other: { name: 'Other', edit: 'warden-no-such-other', read: 'warden-no-such-other' } };
  assert.equal((await pickAgent(none, undefined, env)).agent, 'claude', 'falls back to the first agent listed');
  assert.equal((await pickAgent({ direct: { name: 'Direct', edit: JSON.stringify(program), read: JSON.stringify(program) } }, undefined, env)).installed.direct, true);
});

test('hunk actions receive the hunk, ask for instructions and return answers', async t => {
  const { work, tree, run, prompt } = await fixture(t);
  const inputs = { file: 'guide.md', hunk: '@@ -3 +3 @@\n-Start at the lake.\n+Climb the ridge.', hunkLines: '3' };
  const explain = await runAgentAction({
    tree, action: action('Explain hunk'), inputs, signal: new AbortController().signal, env: process.env,
    lock: operation => operation(), emit() {},
    agent: { name: 'Test agent', edit: 'unused', read: `${quote(process.execPath)} -e ${quote("require('fs').readFileSync(0); console.log('  It swaps the start.  ')")}` },
  });
  assert.deepEqual([explain.status, explain.message, explain.answer], ['done', 'The agent replied.', 'It swaps the start.']);

  assert.equal((await run(action('Revise hunk'))).message, 'Describe what the agent should do.');
  assert.match((await run(action('Explain hunk'))).message, /Start this action from a diff hunk/);
  const revised = await runAgentAction({
    tree, action: action('Revise hunk'), inputs: { ...inputs, input: 'Mention the trailhead' },
    signal: new AbortController().signal, env: process.env, lock: operation => operation(), emit() {},
    agent: { name: 'Test agent', edit: `${quote(process.execPath)} ${quote(join(work, '..', 'agent.cjs'))} read`, read: 'unused' },
  });
  assert.equal(revised.status, 'done', revised.message);
  assert.match(await prompt(), /^In guide\.md, change the code shown in this hunk \(around lines 3 of the current file\) as follows:\nMention the trailhead\n\nThe hunk, as a diff of the current file:\n@@ -3 \+3 @@\n/);
});

test('adds new built-in actions to an older actions file once', () => {
  const { addNewDefaults } = require('../dist/agent.cjs');
  const first = ['Update from main', 'Resolve conflicts', 'Draft commit message'];
  const custom = { name: 'Run tests', steps: [{ git: ['status'] }] };
  const older = JSON.stringify({ agents: defaultCatalog.agents, actions: [action('Update from main'), action('Draft commit message'), custom] });
  // Nothing recorded yet: an older file only gains the actions it lacks that were never offered.
  const upgraded = addNewDefaults(older, first);
  assert.deepEqual(upgraded.added, ['Explain hunk', 'Explain conflict', 'Revise hunk', 'Summarize branch', 'Blast radius']);
  assert.deepEqual(parseCatalog(upgraded.text).actions.map(item => item.name),
    ['Update from main', 'Draft commit message', 'Run tests', 'Explain hunk', 'Explain conflict', 'Revise hunk', 'Summarize branch', 'Blast radius']);
  assert.deepEqual(addNewDefaults(older, []).added, ['Resolve conflicts', 'Explain hunk', 'Explain conflict', 'Revise hunk', 'Summarize branch', 'Blast radius']);
  // Once offered, a removed action stays removed.
  assert.deepEqual(addNewDefaults(older, defaultCatalog.actions.map(item => item.name)), { added: [] });
});

test('finds conflicted sections with nearby lines and merges close ones', () => {
  const { conflictRegions } = require('../dist/agent.cjs');
  const lines = ['a', 'b', 'c', 'd', 'e', '<<<<<<< HEAD', 'ours', '=======', 'theirs', '>>>>>>> topic', 'f', 'g',
    '<<<<<<< HEAD', 'two', '=======', 'deux', '>>>>>>> topic', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o',
    '<<<<<<< HEAD', 'x', '=======', 'y', '>>>>>>> topic', 'p'];
  const regions = conflictRegions(lines.join('\n'));
  assert.equal(regions.lines, '3–20, 23–31');
  assert.ok(regions.text.startsWith('@@ lines 3–20 @@\nc\nd\ne\n<<<<<<< HEAD\nours\n'));
  assert.ok(regions.text.endsWith('@@ lines 23–31 @@\nm\nn\no\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> topic\np'));
  assert.equal(conflictRegions('no markers here\n'), undefined);
  assert.equal(conflictRegions('<<<<<<< HEAD\nunfinished'), undefined);
});

test('Explain conflict fills in the operation and the conflicted sections', async t => {
  const { work, other, tree, prompt } = await fixture(t);
  await writeFile(join(work, 'guide.md'), '# Guide\n\nClimb the ridge.\n');
  git(work, 'commit', '-qam', 'Suggest the ridge');
  await writeFile(join(other, 'guide.md'), '# Guide\n\nStart at the lake shore.\n');
  git(other, 'commit', '-qam', 'Clarify the start');
  git(other, 'push', '-q', 'origin', 'main');
  git(work, 'fetch', '-q');
  assert.throws(() => git(work, 'merge', 'origin/main'));
  const regions = require('../dist/agent.cjs').conflictRegions(await readFile(join(work, 'guide.md'), 'utf8'));
  const result = await runAgentAction({
    tree, action: action('Explain conflict'), signal: new AbortController().signal, env: process.env,
    inputs: { file: 'guide.md', hunk: regions.text, hunkLines: regions.lines }, lock: operation => operation(), emit() {},
    agent: { name: 'Test agent', edit: 'unused', read: `${quote(process.execPath)} ${quote(join(work, '..', 'agent.cjs'))} read` },
  });
  assert.equal(result.status, 'done', result.message);
  assert.match(await prompt(), /^Git stopped a merge with a conflict in guide\.md\. Explain what each side changed[\s\S]*\n@@ lines 1–7 @@\n# Guide\n\n<<<<<<< HEAD\nClimb the ridge\.\n=======\nStart at the lake shore\.\n>>>>>>> origin\/main/);
});
