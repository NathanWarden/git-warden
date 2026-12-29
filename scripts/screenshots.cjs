const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { app } = require('electron');
const { setTimeout: delay } = require('node:timers/promises');

// A trail badge with an inverted palette and a new stand of trees.
function badge(after) {
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 420;
  const ctx = canvas.getContext('2d');
  const ink = '#14243c';
  const paper = '#ffdfac';
  const polygon = (color, ...points) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.fill();
  };
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 360, 420);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6;
  ctx.strokeRect(18, 18, 324, 384);
  ctx.fillStyle = '#ed713f';
  ctx.beginPath();
  ctx.arc(247, 114, 47, 0, Math.PI * 2);
  ctx.fill();
  polygon('#65868e', [36,250], [116,146], [188,219], [267,155], [324,232], [324,285], [36,285]);
  polygon(ink, [36,285], [173,86], [324,285]);
  polygon(paper, [128,162], [173,102], [219,166], [180,142], [164,158], [159,144]);
  if (after) {
    for (const [x, h] of [[62,90], [96,126], [286,105]]) {
      for (let y = 0; y <= 40; y += 20) {
        polygon(ink, [x-25,245+y], [x,285-h+y], [x+25,245+y]);
      }
    }
  }
  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.font = 'bold 38px sans-serif';
  ctx.fillText('NORTH PASS', 180, 341);
  ctx.font = '20px monospace';
  ctx.fillText('A L P I N E   A T L A S', 180, 375);
  if (after) {
    ctx.globalCompositeOperation = 'difference';
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 360, 420);
  }
  return canvas.toDataURL().split(',')[1];
}

module.exports = async ({ window, run, watch, repo, root, command: git, wav, acceptConfirmation, waitForConfirmation }) => {
  const output = join(__dirname, '..', 'docs', 'screenshots', 'generated');
  mkdirSync(output, { recursive: true });
  window.setContentSize(1360, 820);
  const click = selector => run(`document.querySelector('${selector}').click()`);
  const capture = async (name, selector, top = false) => {
    if (name === 'welcome') {
      await run("document.querySelector('.welcome-mark').decode()");
    } else {
      await watch("document.querySelector('.live-status').textContent === 'Ready'", 'idle repository');
    }
    // Substitute a stable demo path before capture so no local username appears.
    await run(`(async () => {
      document.activeElement.blur();
      for (const label of document.querySelectorAll('bdi, .confirmation-choices small')) {
        label.textContent = label.textContent.replace(${JSON.stringify(root)}, 'Projects');
      }
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    const body = await run('document.body.innerText');
    assert.ok(!body.includes(root) && !await run("!!document.querySelector('.error-bar')"), body);
    const rect = selector && await run(`(() => {
      const box = document.querySelector('${selector}').getBoundingClientRect();
      const pad = ${selector === '#review-diff' ? 0 : 12};
      const x = Math.max(0, Math.floor(box.left) - pad);
      const y = ${top} ? 0 : Math.max(0, Math.floor(box.top) - pad);
      return { x, y, width: Math.min(innerWidth, Math.ceil(box.right) + pad) - x,
        height: Math.min(innerHeight, Math.ceil(box.bottom) + pad) - y };
    })()`);
    // Chromium can still be painting native controls after the DOM is ready.
    let previous;
    for (let attempt = 0; attempt < 12; attempt++) {
      await delay(150);
      const png = (await window.webContents.capturePage(rect)).toPNG();
      if (previous?.equals(png)) {
        writeFileSync(join(output, name + '.png'), png);
        console.log('Captured', name);
        return;
      }
      previous = png;
    }
    throw new Error('View did not settle: ' + name);
  };
  const write = (file, data) => writeFileSync(join(repo, file), data);
  const draw = async after => write('north-pass.png', Buffer.from(await run(`(${badge})(${after})`), 'base64'));
  const commit = (message, body) => {
    git('add', '.');
    git('commit', '-m', message, ...(body ? ['-m', body] : []));
  };
  process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = '2026-04-15T12:00:00Z';
  git('config', 'user.name', 'Alex Rivera');
  git('config', 'user.email', 'alex@example.test');
  write('guide.md', '# North Pass\n\nStart at the lake.\n');
  // Trail data gives the Blast radius graph a codebase large enough to compare a change with.
  mkdirSync(join(repo, 'data'), { recursive: true });
  write('data/waypoints.csv', 'trail,waypoint,elevation\n' + Array.from({ length: 400 }, (_, index) =>
    `north-pass,${index + 1},${1200 + index * 3}`).join('\n') + '\n');
  commit('Start the trail guide');
  git('switch', '-c', 'art');
  await draw(false);
  commit('Draw the North Pass badge');
  git('switch', 'main');
  write('arrival.wav', wav(4));
  commit('Add the arrival chime');
  git('merge', '--no-ff', 'art', '-m', 'Merge trail artwork');
  git('branch', 'ridge');
  write('guide.md', '# North Pass\n\nFollow the lake trail.\n');
  commit('Clarify the starting point');
  const route = "export const northPass = {\n  name: 'North Pass',\n  distance: 8.4,\n  climb: 610,\n  start: 'Lake parking',\n  end: 'Summit hut',\n  season: 'summer',\n  markers: ['lake', 'ridge'],\n  sound: 'arrival.wav',\n};\n";
  write('src/markers.js', "export const markers = ['lake', 'ridge'];\n");
  write('src/routes.js', route);
  commit('Map the North Pass route', 'Adds the route summary and trail markers used by the guide.');
  git('tag', 'v1.0');
  for (const [tag, revision] of [['v0.9', 'HEAD^'], ['v0.8', 'art'], ['v0.7', 'art^']]) git('tag', tag, revision);
  for (const [name, revision] of [['autumn-colors', 'HEAD^'], ['lake-loop', 'art^'], ['signage', 'ridge^']]) git('branch', name, revision);
  git('remote', 'rename', 'secondary', 'upstream');
  write('guide.md', '# North Pass\n\nTake the winter detour.\n');
  git('stash', 'push', '-m', 'Winter detour notes');
  git('worktree', 'add', join(root, 'Winter routes'), '-b', 'winter');
  const winter = (message, file, before, after) => {
    const path = join(root, 'Winter routes', file);
    writeFileSync(path, readFileSync(path, 'utf8').replace(before, after));
    git('-C', join(root, 'Winter routes'), 'commit', '-am', message);
  };
  winter('Mark the ranger hut', 'src/markers.js', "'ridge'", "'ridge', 'ranger hut'");
  winter('Shorten the winter route', 'src/routes.js', 'distance: 8.4', 'distance: 6.1');
  winter('Set the winter season', 'src/routes.js', "season: 'summer'", "season: 'winter'");
  writeFileSync(join(root, 'Winter routes', 'guide.md'), '# North Pass\n\nTake the winter detour past the ranger hut.\n');
  await draw(true);
  git('add', 'north-pass.png');
  write('arrival.wav', wav(6));
  const revised = route.replace('8.4', '9.2').replace('610', '675').replace("'ridge'", "'ridge', 'summit'");
  write('src/routes.js', revised);
  // Use the runner's Node executable so agent detection finds the stand-in on Windows.
  const agentScript = join(root, 'agent.cjs');
  writeFileSync(agentScript, `
    const { readFileSync, writeFileSync } = require('node:fs');
    const prompt = readFileSync(0, 'utf8');
    if (prompt.startsWith('Estimate the blast radius')) {
      console.log(JSON.stringify({ risk: 46, summary: 'The new distance and climb flow into the trail guide and the summit marker list.',
        reasons: ['The guide quotes the route distance in prose', 'Adding a summit marker changes what the marker list shows'],
        dependents: [{ path: 'guide.md', reason: 'Describes the North Pass distance' }, { path: 'src/markers.js', reason: 'Lists the markers this route uses' }] }));
    } else if (prompt.startsWith('Summarize what this branch')) {
      console.log('The North Pass route now describes the winter trip instead of the summer one.\\n\\n- The listed distance is shorter, at 6.1 km instead of 8.4 km.\\n- The ranger hut is now marked on the route.');
    } else if (prompt.startsWith('Decide which of these Git branches')) {
      console.log(JSON.stringify([{ branch: 'lake-signs', reason: 'Main has the same signs, reworded, in “Add signs around the lake”.' }]));
    } else if (prompt.startsWith('Explain')) {
      console.log('Lengthens the North Pass route from 8.4 to 9.2 km and raises the climb from 610 to 675 m to match the new summit marker.\\n\\nCheck that the trail guide quotes the same distance.');
    } else {
      writeFileSync('guide.md', '# North Pass\\n\\nStart at the lake, then climb the eastern ridge.\\n');
      console.log('guide.md: kept the lake start from main and the ridge climb from this branch.');
    }
  `);
  const agentCommand = `"${process.env.WARDEN_SMOKE_NODE}" "${agentScript}"`;
  writeFileSync(join(root, 'profile', 'agent-actions.json'), JSON.stringify({
    agents: { claude: { name: 'Claude Code', edit: agentCommand, read: agentCommand } },
    actions: require('../dist/agent.cjs').defaultCatalog.actions,
  }, null, 2));
  const previewsOnly = process.env.WARDEN_PREVIEWS_ONLY === '1';
  if (!previewsOnly) await capture('welcome', '.welcome-main');
  await click('.welcome-actions button');
  await waitForConfirmation('Trust this repository?');
  await acceptConfirmation();
  const select = async file => {
    const row = `[...document.querySelectorAll('.file-row')].find(b => b.textContent.includes('${file}'))`;
    await watch(`!!${row}`, file);
    await run(`if (${row}.getAttribute('aria-current') !== 'true') ${row}.click()`);
  };
  await watch("!!document.querySelector('.file-row')", 'initial changes');
  const summit = after => `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
    <rect x="12" y="12" width="232" height="232" rx="54" fill="#123c50"/>
    <circle cx="${after ? 173 : 150}" cy="83" r="34" fill="#ffb45d"/>
    <path d="M28 187L110 58L192 187Z" fill="#69c6af"/>
    <path d="M80 105L110 58L140 105L114 94L102 112Z" fill="#f7f3de"/>
    <path d="M88 187L164 111L228 187Z" fill="#29948d"/>
    <path d="M52 201H204" stroke="#f7f3de" stroke-width="6" stroke-linecap="round"/>
  </svg>`;
  const icon = readFileSync(join(__dirname, '../assets/icon.ico'));
  const cursor = Buffer.from(icon);
  cursor.writeUInt16LE(2, 2);
  for (let i = 6; i < 6 + 16 * cursor.readUInt16LE(4); i += 16) cursor.writeUInt32LE(0, i + 4);
  write('summit.svg', summit(false));
  write('pointer.cur', cursor);
  git('add', 'summit.svg', 'pointer.cur');
  write('summit.svg', summit(true));
  for (let i = 6; i < 6 + 16 * cursor.readUInt16LE(4); i += 16) cursor.writeUInt16LE(3, i + 4);
  write('pointer.cur', cursor);
  write('app.icns', readFileSync(join(__dirname, '../assets/icon.icns')));
  write('app.ico', icon);
  write('invalid.svg', '<svg>');
  write('oversized.svg', summit(false).replace('width="256"', 'width="25000"'));
  const samples = ['bitmap.ico', 'legacy.icns', 'alpha.avif', 'animated.avif'];
  for (const name of samples) write(name, readFileSync(join(__dirname, '../tests/fixtures', name)));
  await click('[aria-label="Refresh repository"]');
  for (const [file, label] of [['app.icns', '1024 × 1024'], ['app.ico', '256 × 256'],
    ['legacy.icns', '16 × 16'], ['bitmap.ico', '16 × 16'], ['alpha.avif', '2 × 2'], ['animated.avif', '16 × 16 · first frame']]) {
    await select(file);
    await watch(`document.querySelector('.file-heading h2')?.innerText === '${file}' &&
      document.querySelector('.image-panels')?.innerText.includes('${label}')`, file);
    if (file === 'legacy.icns') await watch(`document.querySelector('[aria-label="After image"]')
      ?.getContext('2d').getImageData(0, 0, 1, 1).data.join() === '255,0,0,128'`, 'Mac icon mask');
    if (file === 'alpha.avif') await watch(`(() => {
      const ctx = document.querySelector('[aria-label="After image"]')?.getContext('2d');
      return ctx && ctx.getImageData(0, 0, 1, 1).data[3] === 255 && ctx.getImageData(0, 1, 1, 1).data[3] === 0;
    })()`, 'AVIF alpha channel');
  }
  await select('oversized.svg');
  await watch("document.querySelector('.svg-fallback')?.innerText.includes('too large')", 'SVG pixel limit');
  await select('invalid.svg');
  await watch("!!document.querySelector('.svg-fallback') && !!document.querySelector('.text-diff')", 'SVG fallback');
  const unstaged = file => run(`[...document.querySelectorAll('.file-row')].filter(b => b.textContent.includes('${file}')).at(-1).click()`);
  await unstaged('pointer.cur');
  await watch("document.querySelector('.image-panels')?.innerText.includes('Hotspot 3, 0') && document.querySelector('.image-panels')?.innerText.includes('Hotspot 0, 0')", 'cursor hotspots');
  await run(`(() => {
    const size = document.querySelector('.diff-mode select');
    size.value = '128 × 128';
    size.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await watch("document.querySelector('.image-panels')?.innerText.includes('128 × 128')", 'size selection');
  await capture('cursor', '#review-diff');
  await unstaged('summit.svg');
  await watch("document.querySelector('.image-tools')?.innerText.includes('changed pixels') && !!document.querySelector('.image-wipe-control')", 'SVG comparison');
  await capture('svg', '#review-diff');
  await click('[aria-label="SVG view"] button:last-child');
  await watch("document.querySelector('.text-diff')?.innerText.includes('Stage hunk')", 'SVG source');
  if (previewsOnly) {
    await click('[aria-label="SVG view"] button:first-child');
    await watch("!!document.querySelector('.image-wipe-control')", 'back to preview');
    await click('[aria-label="Zoom in"]');
    await watch("document.querySelector('[title=\"Actual size\"]')?.innerText === '125%'", 'SVG zoom');
    git('commit', '-m', 'Initial artwork');
    git('add', 'summit.svg');
    git('commit', '-m', 'Move the sun');
    await click('[aria-label="Refresh repository"]');
    await watch("![...document.querySelectorAll('.file-row')].some(row => row.textContent.includes('summit.svg')) && document.querySelector('.live-status').textContent === 'Ready'", 'commit artwork');
    const external = await run("new URL('./icon.png', location.href).href");
    write('summit.svg', summit(true).replace('</svg>', `
      <script>document.documentElement.remove()</script>
      <image href="${external}" width="256" height="256"/>
    </svg>`));
    await click('[aria-label="Refresh repository"]');
    await select('summit.svg');
    await watch("document.querySelector('.image-tools')?.textContent.includes('No visual change')", 'static SVG without scripts or external images');
    await click('.view-tabs button:last-child');
    await watch("!!document.querySelector('.history-file .image-wipe-control')", 'SVG history');
    await run(`(() => {
      const mode = document.querySelector('.history-file .image-controls select');
      mode.value = 'exact';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await watch("!!document.querySelector('.history-file .image-legend')", 'SVG pixel mask');
    return;
  }
  git('restore', '--staged', 'summit.svg', 'pointer.cur');
  for (const file of ['summit.svg', 'pointer.cur', 'app.ico', 'app.icns', 'invalid.svg', 'oversized.svg', ...samples]) rmSync(join(repo, file));
  await click('[aria-label="Refresh repository"]');
  await select('north-pass.png');
  await watch("!!document.querySelector('.image-wipe-control')", 'default image wipe');
  await capture('wipe', '.image-review');
  await run(`(() => {
    const mode = document.querySelector('.image-controls select');
    mode.value = 'inversion';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await watch("document.querySelector('.image-legend')?.textContent.includes('Color inversion compensated')", 'badge diff');
  await capture('images');
  await select('arrival.wav');
  await watch("document.querySelectorAll('audio').length === 2 && [...document.querySelectorAll('audio')].every(a => a.readyState >= 2)", 'audio players');
  await capture('audio', '.audio-panels');
  await select('routes.js');
  await watch("document.body.innerText.includes('Stage hunk')", 'routes');
  const textMode = value => run(`(() => {
    const mode = document.querySelector('.diff-mode select');
    mode.value = '${value}';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await textMode('wipe');
  const markers = ['lake', 'bridge', 'meadow', 'shelter', 'north fork', 'ridge', 'lookout', 'upper lake', 'switchbacks', 'saddle', 'summit', 'summit hut'];
  write('src/routes.js', revised.replace("'lake', 'ridge', 'summit'", "'" + markers.join("', '") + "'"));
  await watch("document.querySelector('.wipe-after')?.textContent.includes('switchbacks')", 'wide text wipe');
  await capture('text-wipe');
  write('src/routes.js', revised);
  await watch("document.querySelector('.wipe-after')?.textContent.includes(\"'ridge', 'summit'\")", 'restore route');
  await run("document.querySelector('.file-row').dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, ctrlKey: true }))");
  await watch("!!document.querySelector('.file-search input')", 'file filter');
  await run(`(() => {
    const input = document.querySelector('.file-search input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'src/');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await watch("document.querySelectorAll('.file-row').length === 1", 'filtered files');
  await capture('file-filter', '.sidebar');
  await click('[aria-label="Close file filter"]');
  await textMode('split');
  await run("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, ctrlKey: true }))");
  await watch("!!document.querySelector('.find-bar input')", 'find');
  await run(`(() => {
    const input = document.querySelector('.find-bar input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'ridge');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await watch("!!document.querySelector('mark.find-current')", 'matches');
  await capture('hunks');
  await click('[aria-label="Close find"]');
  await run("[...document.querySelectorAll('.hunk-actions .agent-button')].find(b => b.textContent.includes('Explain hunk')).click()");
  await watch("!!document.querySelector('.agent-bar[data-status=done] .agent-answer')", 'hunk explanation');
  await capture('hunk-agent');
  await click('[aria-label="Dismiss agent result"]');
  await click('#review-tab-blast');
  await watch("document.querySelector('.blast-panel .blast-note')?.textContent.includes('is the main branch')", 'blast radius on main');
  await run("[...document.querySelectorAll('.blast-panel .segmented button')].find(b => b.textContent === 'Working changes').click()");
  await watch("document.querySelector('.blast-actions button')?.textContent.includes('Analyze')", 'blast radius measured');
  await click('.blast-actions button');
  await watch("!!document.querySelector('.blast-score') && !!document.querySelector('.agent-bar[data-status=done]')", 'blast radius result');
  await click('[aria-label="Dismiss agent result"]');
  await click('.blast-dependents summary');
  await capture('blast-radius');
  git('update-ref', 'refs/remotes/upstream/main', 'HEAD^');
  await run("[...document.querySelectorAll('.blast-panel .segmented button')].find(b => b.textContent === 'Branch').click()");
  const compareWith = remote => run(`(() => {
    const choice = document.querySelector('.blast-compare select');
    choice.value = '${remote && 'remote:' + remote}';
    choice.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await compareWith('upstream');
  await watch("document.querySelector('.blast-scope')?.textContent.includes('upstream/main') && !document.querySelector('.blast-actions button').disabled", 'comparison with upstream');
  await click('.blast-actions button');
  await watch("!!document.querySelector('.blast-score') && !!document.querySelector('.agent-bar[data-status=done]')", 'upstream comparison result');
  await click('[aria-label="Dismiss agent result"]');
  await capture('blast-remote', '.blast-panel');
  await compareWith('');
  git('update-ref', '-d', 'refs/remotes/upstream/main');
  await click('#review-tab-diff');
  mkdirSync(join(repo, 'logs'), { recursive: true });
  write('logs/north-pass.log', 'Reached the summit hut\n');
  write('logs/ridge.log', 'Fog on the ridge\n');
  await select('north-pass.log');
  await run(`[...document.querySelectorAll('.file-row')].find(b => b.textContent.includes('north-pass.log'))
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 300 }))`);
  await run("[...document.querySelectorAll('.file-menu button')].find(b => b.textContent === 'Ignore…').click()");
  await watch("!!document.querySelector('.ignore-dialog .ignore-choice')", 'ignore dialog');
  await run("[...document.querySelectorAll('.ignore-choice label')].find(l => l.textContent.includes('*.log')).click()");
  await watch("document.querySelector('.ignore-preview')?.textContent.includes('Hides 2 untracked files')", 'ignore preview');
  await capture('ignore', 'dialog[open]');
  await click('.ignore-dialog .modal-actions button');
  rmSync(join(repo, 'logs'), { recursive: true });
  await watch("![...document.querySelectorAll('.file-row')].some(b => b.textContent.includes('.log'))", 'logs removed');
  await click('.branch-context');
  await watch("document.querySelectorAll('.tree-choice').length === 2", 'worktrees');
  await capture('worktrees', '.worktrees .popover', true);
  await click('.branch-context');
  // The git-warden command reaches a running window as a second instance. Nothing listens for this reply.
  const openBranch = (branch, review) => app.emit('second-instance', {}, [], root, { request: { path: repo, branch, ...review, reply: join(root, 'reply') } });
  const shownBranch = branch => watch(`document.querySelector('.branch-menu .menu-label')?.textContent === '${branch}'`, branch + ' opened');
  openBranch('winter');
  await waitForConfirmation('Trust this repository?');
  await acceptConfirmation();
  await shownBranch('winter');
  await watch("document.querySelector('.text-diff')?.textContent.includes('ranger hut')", 'winter edit');
  await capture('open-command');
  openBranch('winter', { file: 'src/routes.js', line: 7 });
  await watch("document.querySelector('.branch-header .description-toggle')?.textContent === '3 commits' && document.querySelectorAll('tr[data-target]').length === 2 && document.querySelectorAll('.history-file .hunk').length === 2", 'branch review');
  await capture('branch');
  await click('.branch-header .agent-button');
  await watch("!!document.querySelector('.agent-bar[data-status=done] .agent-answer')", 'branch summary');
  await capture('branch-summary');
  await click('[aria-label="Dismiss agent result"]');
  await click('.view-tabs button');
  const remoteBranches = ['origin/autumn-colors', 'origin/feature/winter-season/avalanche-warnings', 'origin/main', 'upstream/main', 'upstream/trail-signs'];
  for (const name of remoteBranches) git('update-ref', 'refs/remotes/' + name, 'main');
  openBranch('main');
  await shownBranch('main');
  await click('.branch-menu summary');
  await watch("document.querySelectorAll('.ref-list').length === 3 && document.querySelectorAll('.ref-rows button').length >= 15", 'branch menu');
  await capture('branches', '.branch-menu .popover', true);
  await click('.branch-menu summary');
  for (const name of remoteBranches) git('update-ref', '-d', 'refs/remotes/' + name);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('branch', '--set-upstream-to=origin/main', 'main');
  await click('[aria-label="Refresh repository"]');
  await watch("document.querySelector('.sync-actions .primary')?.textContent.includes('Push to')", 'push destination');
  await run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }))");
  await watch("document.querySelectorAll('.sync-actions [data-alternate]').length === 3", 'Option marks');
  await capture('option-held', '.sync-actions');
  assert.equal(await run("!!document.querySelector('.commit-form [data-alternate]')"), false, 'only one staged file');
  await run("window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }))");
  git('add', 'arrival.wav');
  await click('[aria-label="Refresh repository"]');
  await watch("document.querySelector('.commit-form .primary').textContent.includes('Commit 2 files')", 'two staged files');
  await run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }))");
  await watch("document.querySelector('.commit-form [data-alternate]')?.textContent.includes('Group 2 files into commits')", 'grouped commit available');
  await capture('grouped-commit', '.commit-form');
  git('restore', '--staged', 'arrival.wav');
  await run("window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }))");
  git('branch', '--unset-upstream', 'main');
  git('update-ref', '-d', 'refs/remotes/origin/main');
  await click('[aria-label="Refresh repository"]');
  await watch("document.querySelector('.sync-actions .primary')?.textContent.includes('Publish')", 'no upstream');
  await run("document.querySelector('.sync-actions button').dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))");
  await watch("!!document.querySelector('dialog[open][aria-label=\"Fetch from remote\"] select')", 'remote picker');
  await capture('choose-remote', 'dialog[open]');
  await click('dialog[open] [aria-label="Close dialog"]');
  await click('.stash-bar button');
  await watch("document.querySelector('dialog[open]')?.textContent.includes('Winter detour notes')", 'stash');
  await capture('stashes', 'dialog[open]');
  await click('dialog[open] .modal-actions button');
  await click('.view-tabs button:last-child');
  await watch("document.querySelectorAll('.commit-row').length >= 6 && document.querySelectorAll('.history-file .text-diff').length === 2 && document.querySelector('.history-diffs').textContent.includes('northPass') && document.querySelector('.description-toggle') && !document.querySelector('.commit-message')", 'graph');
  await capture('history');
  // Capture during a drag so the divider is highlighted.
  const divider = await run("(() => { const box = document.querySelector('.sidebar-resizer').getBoundingClientRect(); return { x: Math.round(box.x + 4), y: Math.round(box.y + box.height / 2) }; })()");
  window.webContents.sendInputEvent({ type: 'mouseDown', ...divider, button: 'left', clickCount: 1 });
  window.webContents.sendInputEvent({ type: 'mouseMove', x: divider.x + 160, y: divider.y, modifiers: ['leftButtonDown'] });
  await watch("document.querySelector('.sidebar').getBoundingClientRect().width > 470", 'wider sidebar');
  await capture('resize-sidebar');
  window.webContents.sendInputEvent({ type: 'mouseUp', x: divider.x + 160, y: divider.y, button: 'left', clickCount: 1 });
  await run("document.querySelector('.sidebar-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
  await run("[...document.querySelectorAll('.file-actions button')].find(b => b.textContent === 'Edit Tags').click()");
  await watch("document.querySelector('.tag-status')?.textContent === 'Not pushed'", 'tag status');
  await capture('tags', 'dialog[open]');
  await click('.tag-editor .modal-actions button');
  await click('.compare-button');
  await watch("!!document.querySelector('dialog[open] select')", 'comparison form');
  await run(`(() => {
    const [base, target] = document.querySelectorAll('dialog[open] select');
    base.value = 'refs/heads/ridge';
    target.value = 'refs/heads/main';
    document.querySelector('dialog[open] .primary').click();
  })()`);
  await watch("document.querySelector('.history-header h2')?.textContent === 'Revision comparison' && document.querySelectorAll('.history-file .text-diff').length === 3", 'continuous revision comparison');
  await click('.view-tabs button:first-child');
  commit('Update trail markers and audio');
  await watch("document.querySelector('.live-status').textContent === 'Ready' && !document.querySelector('.file-row')", 'clean tree');
  await click('.agent-menu summary');
  await watch("document.querySelector('.agent-menu .popover')?.textContent.includes('Runs Claude Code')", 'agent menu');
  await capture('agent-menu', '.agent-menu .popover', true);
  await click('.agent-menu summary');
  git('switch', 'ridge');
  write('guide.md', '# North Pass\n\nClimb the eastern ridge.\n');
  commit('Suggest a ridge approach');
  git('switch', 'main');
  assert.throws(() => git('merge', 'ridge'), error => error.status === 1);
  await click('[aria-label="Refresh repository"]');
  await select('guide.md');
  await watch("!!document.getElementById('working-result')", 'conflict');
  await capture('conflicts');
  await click('.operation-bar .agent-button');
  await watch("document.querySelector('.agent-bar[data-status=done]') && document.getElementById('working-result')?.value.includes('eastern ridge')", 'agent resolution');
  await click('.agent-log summary');
  await capture('agent');
  git('merge', '--abort');
  write('.git/info/exclude', 'worktrees/\n');
  const finished = (name, file, text) => {
    // Worktrees inside the repository folder share its trust.
    const path = join(repo, 'worktrees', name);
    git('worktree', 'add', path, '-b', name);
    writeFileSync(join(path, file), text);
    git('-C', path, 'add', '.');
    git('-C', path, 'commit', '-m', 'Work on ' + name);
    return path;
  };
  finished('hut-map', 'hut.md', 'The ranger hut has six bunks.\n');
  git('worktree', 'remove', finished('lake-signs', 'signs.md', 'Turn left at the lake.\n'));
  git('merge', '--squash', 'hut-map');
  git('commit', '-m', 'Map the ranger hut');
  write('signs.md', 'Turn left when you reach the lake.\n');
  commit('Add signs around the lake');
  git('push', 'origin', 'main');
  await click('[aria-label="Refresh repository"]');
  const cleanup = "[...document.querySelectorAll('.agent-menu .popover button')].find(button => button.textContent.startsWith('Clean up merged branches'))";
  await watch(`!!${cleanup} && !${cleanup}.disabled`, 'cleanup action');
  await run(`${cleanup}.click()`);
  await waitForConfirmation('Delete merged branches?');
  await capture('cleanup', 'dialog[open]');
  await acceptConfirmation();
  await watch("document.querySelector('.agent-bar[data-status=done]')?.textContent.includes('Deleted')", 'cleanup result');
};
