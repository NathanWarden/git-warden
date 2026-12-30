const assert = require('node:assert/strict');
const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const { execFileSync } = require('node:child_process');
const { createServer } = require('node:http');
const { createServer: createSocketServer } = require('node:net');
const { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const root = process.env.WARDEN_SMOKE_ROOT;
assert.ok(root, 'Run the smoke test with npm run smoke');
const restart = process.env.WARDEN_SMOKE_RESTART === '1';
const screenshots = process.env.WARDEN_SCREENSHOTS === '1';
const hidden = process.env.WARDEN_SHOW_WINDOW !== '1';
if (hidden) app.dock?.hide();
app.commandLine.appendSwitch('mute-audio');
const repoName = screenshots ? 'Alpine Atlas' : 'David and His Mighty Men';
const repo = join(root, repoName);
const subfolder = join(repo, 'src');
const activeName = 'Active repository';
const linkedFolder = join(root, 'Linked folder');
const missingName = 'Disconnected repository';
const closedName = 'Closed repository';
const missingRepo = join(root, missingName);
const offlineRepo = join(root, 'offline');
const profile = join(root, 'profile');
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');
let selectedDirectory = repo;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selectedDirectory] });
dialog.showMessageBox = async () => { throw new Error('Expected an in-app confirmation dialog.'); };

const git = (args, cwd = repo) => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe' }).toString();
const command = (...args) => git(args);
if (!restart) {
  mkdirSync(subfolder, { recursive: true });
  command('init', '-b', 'main');
  command('config', 'user.name', 'Smoke Test');
  command('config', 'user.email', 'smoke@example.test');
  command('init', '--bare', join(root, 'origin.git'));
  command('remote', 'add', 'origin', join(root, 'origin.git'));
  command('init', '--bare', join(root, 'secondary.git'));
  command('remote', 'add', 'secondary', join(root, 'secondary.git'));
} else {
  renameSync(join(repo, '.git'), join(root, 'old-git-dir'));
  command('init', '-b', 'main');
  renameSync(missingRepo, offlineRepo);
}

// When set, runs after a snapshot is read and before the renderer receives it.
let beforeSnapshotReply;
let actionFinished;
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => handle(channel, async (...args) => {
  try { return await listener(...args); }
  finally {
    if (channel === 'snapshot') await beforeSnapshotReply?.();
    if (channel === 'action') actionFinished?.();
  }
});

require('../dist/main.cjs');

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function until(check, label) {
  for (let index = 0; index < 150; index++) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

function bitmap() {
  const bytes = Buffer.alloc(58);
  bytes.write('BM');
  bytes.writeUInt32LE(58, 2);
  bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeUInt32LE(1, 18);
  bytes.writeUInt32LE(1, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(24, 28);
  bytes.writeUInt32LE(4, 34);
  bytes[56] = 255;
  return bytes.toString('base64');
}

function gif() {
  const bytes = Buffer.from('47494638396101000100800000ff00000000002c00000000010001000002024401003b', 'hex');
  return Buffer.concat([bytes.subarray(0, -1), bytes.subarray(19)]).toString('base64');
}

function wav(seconds) {
  const sampleRate = 8000;
  const bytes = Buffer.alloc(44 + 2 * sampleRate * seconds);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(2 * sampleRate, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

function orient(jpeg) {
  // APP1 EXIF with TIFF orientation 6 (90 degrees clockwise).
  const segment = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]).toString('base64');
}

async function main() {
  await app.whenReady();
  await until(() => BrowserWindow.getAllWindows().length, 'window');
  const window = BrowserWindow.getAllWindows()[0];
  window.webContents.setBackgroundThrottling(false);
  if (hidden) {
    assert.ok(!window.isVisible());
    window.on('show', () => assert.fail('Unexpected visible test window'));
    // Match the screenshot viewport while preserving the saved size on restart.
    if (!restart && !screenshots) window.setContentSize(1360, 820);
  }
  const run = (code, userGesture) => window.webContents.executeJavaScript(code, userGesture);
  const watch = async (value, label) => until(() => run(value), label);
  const confirmation = "document.querySelector('dialog[open]:has(.confirmation-detail)')";
  const waitForConfirmation = title => watch(`${confirmation}?.getAttribute('aria-label') === ${JSON.stringify(title)}`, title);
  const acceptConfirmation = () => run(`${confirmation}.querySelector('button.primary').click()`);
  const tabButton = name => `[...document.querySelectorAll('.repo-tab-button')].find(button =>
    button.querySelector('.repo-tab-name').textContent === ${JSON.stringify(name)})`;
  const tabNames = "[...document.querySelectorAll('.repo-tab-name')].map(label => label.textContent)";
  // Scroll events arrive with the next frame. A person cannot act before then, but a test can.
  const settleScroll = () => run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))');
  const selectTab = name => run(`${tabButton(name)}.click()`);
  const activeTab = "document.querySelector('.repo-tab-button[aria-current=page] .repo-tab-name')?.textContent";
  const retry = () => run("document.querySelector('[aria-label=\"Repository unavailable\"] .primary').click()");
  const pressKey = keyCode => {
    if (!hidden) {
      window.focus();
      window.webContents.focus();
    }
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  };
  window.webContents.on('console-message', details => {
    if (details.level === 'error') process.stderr.write(details.message + '\n');
  });
  await watch("!!window.warden && !!document.querySelector('.navbar')", 'workspace UI and isolated preload');
  if (screenshots) {
    return require('./screenshots.cjs')({ window, run, watch, repo, root, command, wav, acceptConfirmation, waitForConfirmation });
  }
  if (hidden) {
    window.webContents.debugger.attach();
    await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  }

  if (restart) {
    if (process.platform === 'win32') {
      if (!hidden) {
        assert.ok(window.isMaximized(), 'restored maximized window');
        window.unmaximize();
        await until(() => !window.isMaximized(), 'restore normal size');
      }
      assert.deepEqual(window.getSize(), [1000, 700]);
    }
    await watch("!!document.querySelector('.repo-toolbar')", 'trusted repository restored');
    assert.deepEqual(await run(tabNames), [missingName, repoName, activeName]);
    assert.equal(await run(activeTab), activeName);
    assert.equal(await run("document.querySelector('.branch-context small').textContent"), linkedFolder);
    assert.equal(await run("document.querySelector('#commit-summary').value"), 'Linked draft');
    assert.equal(await run(`!!${confirmation}`), false, 'startup should not ask for trust');
    await selectTab(repoName);
    await watch("document.querySelector('[aria-label=\"Repository unavailable\"]')?.textContent.includes('needs your approval')",
      'replacement repository placeholder');
    await retry();
    await waitForConfirmation('Trust this repository?');
    pressKey('Escape');
    await watch(`!${confirmation} && !document.querySelector('[aria-label="Repository unavailable"] .primary').disabled`, 'trust retry cancelled');
    await retry();
    await waitForConfirmation('Trust this repository?');
    pressKey('Enter');
    await watch("!!document.querySelector('.repo-toolbar')", 'replacement repository reopened after approval');

    await selectTab(missingName);
    await watch("document.querySelector('[aria-label=\"Repository unavailable\"]')?.textContent.includes('folder is unavailable')",
      'missing repository placeholder');
    renameSync(offlineRepo, missingRepo);
    await retry();
    await watch("!!document.querySelector('.repo-toolbar')", 'missing repository restored via Retry');
    assert.deepEqual(await run(tabNames), [missingName, repoName, activeName]);

    await run("document.querySelector('[aria-label=\"Repository home\"]').click()");
    await until(async () => (await run('window.warden.workspace()')).activePath === null, 'Home selection saved');
    window.webContents.reload();
    await watch("!!document.querySelector('.welcome') && document.querySelectorAll('.repo-tab').length === 3", 'Home restored');
    assert.equal(await run(activeTab), undefined);
    console.log('Electron smoke passed: saved tab order, active tab, placeholders, retry, and Home.');
    return;
  }

  const pixels = await run(String.raw`
    (() => {
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, 1, 1);
      const png = canvas.toDataURL('image/png').split(',')[1];
      const jpeg = canvas.toDataURL('image/jpeg').split(',')[1];
      const webp = canvas.toDataURL('image/webp').split(',')[1];
      ctx.fillStyle = '#00f'; ctx.fillRect(1, 0, 1, 1);
      const changed = canvas.toDataURL('image/png').split(',')[1];
      canvas.width = 3;
      ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = '#ff0'; ctx.fillRect(1, 0, 2, 1);
      const sized = canvas.toDataURL('image/png').split(',')[1];
      canvas.width = 4;
      ctx.fillStyle = '#142850'; ctx.fillRect(0, 0, 4, 1);
      const original = canvas.toDataURL('image/png').split(',')[1];
      ctx.fillStyle = '#ebd7af'; ctx.fillRect(0, 0, 4, 1);
      ctx.fillStyle = '#000'; ctx.fillRect(3, 0, 1, 1);
      const inverted = canvas.toDataURL('image/png').split(',')[1];
      return { png, jpeg, webp, changed, sized, original, inverted };
    })()
  `);
  const jpeg = Buffer.from(pixels.jpeg, 'base64');
  const bad = Buffer.from(pixels.png, 'base64');
  bad.writeUInt32BE(25_000, 16);
  const fixtures = [
    ['png', pixels.png, pixels.changed, 1, [2, 1], false],
    ['jpg', pixels.jpeg, orient(jpeg), 2, [1, 2], false],
    ['webp', pixels.webp, pixels.webp, 0, [2, 1], false],
    ['gif', gif(), gif(), 0, [1, 1], true],
    ['bmp', bitmap(), bitmap(), 0, [1, 1], false],
    ['resized', pixels.png, pixels.sized, 2, [3, 1], false],
    ['added', null, pixels.png, 2, [2, 1], false],
    ['deleted', pixels.png, null, 2, [0, 0], false],
  ];
  for (const [name, before, after, changed, dimensions, animated] of fixtures) {
    const result = await run(String.raw`
      new Promise((resolve, reject) => {
        const worker = new Worker('./image-worker.js', { type: 'module' });
        worker.onerror = () => reject(new Error('Worker failed'));
        worker.onmessage = ({data}) => {
          worker.terminate();
          resolve({ error: data.error, changed: data.changed, dims: data.newSize, animated: data.animated?.[1] });
        };
        const bytes = base64 => base64 ? Uint8Array.from(atob(base64), char => char.charCodeAt(0)) : undefined;
        worker.postMessage({ before: bytes(` + JSON.stringify(before) + String.raw`), after: bytes(` + JSON.stringify(after) + String.raw`) });
      })
    `);
    assert.equal(result.error, undefined, name);
    assert.equal(result.changed, changed, name);
    assert.deepEqual(result.dims, dimensions, name);
    if (after) assert.equal(result.animated, animated, name);
  }
  // A one-pixel preview must still flag the single edit in the second source pixel.
  const reducedMask = await run(`
    new Promise((resolve, reject) => {
      const worker = new Worker('./image-worker.js', { type: 'module' });
      const bytes = base64 => Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      worker.onerror = () => reject(new Error('Preview worker failed'));
      const widths = [1, 2, 1];
      const masks = [];
      worker.onmessage = ({ data }) => {
        if (data.error) { worker.terminate(); reject(new Error(data.error)); return; }
        if (data.frames) masks.push([...data.frames[2].data]);
        const width = widths.shift();
        if (!width) { worker.terminate(); resolve(masks); return; }
        worker.postMessage({ mode: 'exact', region: { x: 0, y: 0, width, height: 1, fullWidth: width, fullHeight: 1 } });
      };
      worker.postMessage({ before: bytes(${JSON.stringify(pixels.png)}), after: bytes(${JSON.stringify(pixels.changed)}) });
    })
  `);
  assert.deepEqual(reducedMask[0], [252, 192, 83, 255], 'a reduced exact mask preserves a single edited pixel');
  assert.equal(reducedMask[1].length, 8);
  assert.deepEqual(reducedMask[2], reducedMask[0], 'returning to fit restores the same mask');
  const matchingTiles = await run(`
    (async () => {
      const worker = new Worker('./image-worker.js', { type: 'module' });
      function send(message) {
        return new Promise((resolve, reject) => {
          worker.onerror = () => reject(new Error('Tile worker failed'));
          worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
          worker.postMessage(message);
        });
      }
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 389;
        canvas.height = 135;
        const ctx = canvas.getContext('2d');
        const bytes = () => Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
        ctx.fillStyle = '#fff';
        ctx.fillRect(128, 0, 261, 135);
        const before = bytes();
        ctx.clearRect(255, 127, 4, 5);
        await send({ before, after: bytes() });
        for (const mode of ['exact', 'magnitude']) {
          const render = async (x, width) => (await send({ mode, region: {
            x, y: 0, width, height: 135, fullWidth: 389, fullHeight: 135
          }})).frames[2].data;
          const full = await render(0, 389);
          for (const [x, width] of [[0, 256], [128, 261], [0, 256]]) {
            const tile = await render(x, width);
            if (!tile.every((value, i) => value === full[4 * (x + Math.floor(i / (4 * width)) * (389 - width)) + i])) return false;
          }
        }
        return true;
      } finally { worker.terminate(); }
    })()
  `);
  assert.ok(matchingTiles, 'overlapping and partial edge tiles match the full mask across mode changes');
  for (const [sample, expected] of [[bad.toString('base64'), /too large/], ['YQ==', /unsupported/]]) {
    const error = await run(`
      new Promise(resolve => {
        const worker = new Worker('./image-worker.js', { type: 'module' });
        worker.onmessage = ({data}) => { worker.terminate(); resolve(data.error); };
        worker.postMessage({ after: Uint8Array.from(atob(${JSON.stringify(sample)}), char => char.charCodeAt(0)) });
      })
    `);
    assert.match(error, expected);
  }

  writeFileSync(join(repo, 'banner.png'), Buffer.from(pixels.original, 'base64'));
  writeFileSync(join(repo, 'deleted.png'), Buffer.from(pixels.png, 'base64'));
  writeFileSync(join(repo, 'sound.wav'), wav(2));
  writeFileSync(join(repo, 'broken.wav'), wav(2));
  const filler = Array.from({ length: 12 }, (_, i) => 'line ' + i + '\n').join('');
  writeFileSync(join(repo, 'notes.txt'), 'before\n' + filler + 'tail\n');
  const batch = ['batch-a.txt', 'batch-b.txt', 'batch-c.txt'];
  for (const path of batch) writeFileSync(join(repo, path), 'committed\n');
  command('add', '.');
  for (let i = 0; i < 32; i++) {
    const trail = i % 30 ? 'trail\n' : 'waypoint\n';
    writeFileSync(join(subfolder, 'trail-' + String(i).padStart(2, '0') + '.txt'), i === 30 ? trail + 'x'.repeat(900) + '\n' + 'row\n'.repeat(100) : trail);
  }
  command('add', 'src');
  command('commit', '-m', 'Initial files', '-m', 'Seeds the smoke fixtures.');
  writeFileSync(join(repo, 'notes.txt'), 'after\n' + filler + 'a much longer tail line that widens only the second hunk\n');
  writeFileSync(join(repo, 'sound.wav'), wav(3));
  writeFileSync(join(repo, 'broken.wav'), 'invalid WAV');
  writeFileSync(join(repo, 'banner.png'), Buffer.from(pixels.inverted, 'base64'));
  command('add', 'banner.png');
  writeFileSync(join(repo, 'added.png'), Buffer.from(pixels.png, 'base64'));
  unlinkSync(join(repo, 'deleted.png'));

  selectedDirectory = subfolder;
  await run("document.querySelector('.welcome-actions button').click()");
  await waitForConfirmation('Trust this repository?');
  assert.equal(await run('document.activeElement.textContent'), 'Trust and open');
  pressKey('Enter');
  await watch(`document.body.innerText.includes(${JSON.stringify(repoName)}) && document.body.innerText.includes('changed pixels')`, 'staged image comparison');
  const tab = await run(`(() => {
    const tab = document.querySelector('.repo-tab');
    const name = tab.querySelector('.repo-tab-name');
    const icons = [...tab.querySelectorAll('button svg')];
    return {
      label: name.textContent,
      truncated: name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis',
      iconsFit: icons.length === 2 && icons.every(icon => {
        const button = icon.closest('button').getBoundingClientRect();
        const bounds = icon.getBoundingClientRect();
        return bounds.left >= button.left && bounds.right <= button.right;
      }),
    };
  })()`);
  assert.deepEqual(tab, { label: repoName, truncated: true, iconsFit: true });
  assert.equal(await run("document.querySelectorAll('.image-panels canvas').length"), 3);
  const selectMode = "document.querySelector('.image-controls select')";
  const diffPixel = x => `[...document.querySelector('canvas[aria-label="Diff image"]').getContext('2d').getImageData(${x}, 0, 1, 1).data]`;
  const yellow = [252, 192, 83, 255];
  assert.equal(await run(`${selectMode}.value`), 'wipe');
  assert.equal(await run("document.querySelector('.image-wipe-control').value"), '50');
  await run(`(() => {
    window.sourceWrites = 0;
    for (const canvas of document.querySelectorAll('.image-panels canvas:not([aria-label="Diff image"])')) {
      const context = canvas.getContext('2d');
      context.putImageData = function (...args) {
        window.sourceWrites++;
        return CanvasRenderingContext2D.prototype.putImageData.apply(this, args);
      };
    }
  })()`);
  await run(`${selectMode}.value = 'inversion'; ${selectMode}.dispatchEvent(new Event('change', { bubbles: true }));`);
  await watch("document.querySelector('.image-legend')?.textContent.includes('Color inversion compensated')", 'selected inversion diff');
  assert.notDeepEqual(await run(diffPixel(0)), yellow);
  assert.deepEqual(await run(diffPixel(3)), yellow);
  assert.equal(await run('window.sourceWrites'), 0, 'mode change reuses both source canvases');
  await run(`(() => {
    for (const canvas of document.querySelectorAll('.image-panels canvas')) delete canvas.getContext('2d').putImageData;
    delete window.sourceWrites;
  })()`);
  assert.equal(await run("document.querySelector('.image-tools > span').textContent"), '4 changed pixels');
  assert.equal(await run(`(() => {
    const count = document.querySelector('.image-tools > span').getBoundingClientRect();
    const dropdown = ${selectMode}.getBoundingClientRect();
    const zoom = document.querySelector('.image-controls .segmented').getBoundingClientRect();
    const panels = document.querySelector('.image-panels').getBoundingClientRect();
    return count.right <= dropdown.left && dropdown.right <= zoom.left && dropdown.bottom <= panels.top;
  })()`), true);
  for (const [mode, marker, expected] of [
    ['exact', 'Modified pixel', yellow],
    ['magnitude', 'Brighter pixels changed more', [169, 169, 169, 255]],
    ['wipe', null, [20, 40, 80, 255]],
    ['inversion', 'Color inversion compensated', null],
  ]) {
    await run(`${selectMode}.value = '${mode}'; ${selectMode}.dispatchEvent(new Event('change', { bubbles: true }));`);
    if (marker) await watch(`document.querySelector('.image-legend')?.textContent.includes('${marker}')`, mode + ' diff mode');
    else await watch("!!document.querySelector('.image-frame > input.image-wipe-control')", 'wipe slider on the image');
    if (expected) assert.deepEqual(await run(diffPixel(0)), expected, mode);
    if (mode === 'wipe') {
      assert.deepEqual(await run(diffPixel(2)), [235, 215, 175, 255]);
      // Constrain the viewports so even the four-pixel fixture needs to fit.
      await run("document.querySelectorAll('.image-viewport').forEach(panel => panel.style.width = '37px')");
      await watch(`[...document.querySelectorAll('.image-viewport')].every(panel =>
        panel.querySelector('canvas').getBoundingClientRect().width < 4 && panel.scrollWidth === panel.clientWidth)`,
        'wipe fits without horizontal scrolling');
      await run("document.querySelectorAll('.image-viewport').forEach(panel => panel.style.removeProperty('width'))");
      await watch(`document.querySelector('.image-frame canvas').getBoundingClientRect().width === 4`, 'restored image fit');
      for (let step = 0; step < 10; step++) await run(`document.querySelector('[aria-label="Zoom in"]').click()`);
      await watch(`document.querySelector('canvas[aria-label="Diff image"]').getBoundingClientRect().width === 32`, 'image zoomed for mouse input');
      const { x, y, right } = await run(`(() => {
        const image = document.querySelector('canvas[aria-label="Diff image"]').getBoundingClientRect();
        return { x: Math.round(image.left + image.width / 2), y: Math.round(image.top + image.height / 2), right: Math.round(image.right) };
      })()`);
      window.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      window.webContents.sendInputEvent({ type: 'mouseMove', x: right, y, modifiers: ['leftButtonDown'] });
      window.webContents.sendInputEvent({ type: 'mouseUp', x: right, y, button: 'left', clickCount: 1 });
      await watch(`${diffPixel(2)}[0] === 20`, 'dragging the on-image handle reveals the original');
      await run("document.querySelector('.image-wipe-control').focus()");
      pressKey('Home');
      await watch(`${diffPixel(0)}[0] === 235`, 'wipe Home key reveals the edit');
      pressKey('End');
      await watch(`${diffPixel(2)}[0] === 20`, 'wipe End key reveals the original');
      await run(`document.querySelector('[aria-label="Fit images"]').click()`);
    }
  }
  for (const [file, missingSide, presentSide] of [
    ['added.png', 'Before', 'After'],
    ['deleted.png', 'After', 'Before'],
  ]) {
    await run(`[...document.querySelectorAll('.file-row')].find(button => button.textContent.includes('${file}')).click()`);
    await watch(`document.querySelector('.image-missing')?.parentElement.querySelector('strong').textContent === '${missingSide}'`,
      'missing image text for ' + file);
    assert.equal(await run(`${selectMode}.value`), 'inversion');
    assert.equal(await run("localStorage.getItem('imageDiffMode')"), 'inversion');
    assert.equal(await run("document.querySelector('.image-missing').textContent"), 'No image');
    assert.deepEqual(await run("[...document.querySelectorAll('.image-panels canvas')].map(canvas => canvas.getAttribute('aria-label'))"),
      [presentSide + ' image', 'Diff image']);
  }
  const selectFile = file => run(`[...document.querySelectorAll('.file-row')].find(button => button.textContent.includes(${JSON.stringify(file)})).click()`);
  await run("window.previousCanvas = document.querySelector('.image-panels canvas'); true");
  writeFileSync(join(repo, 'refresh marker.txt'), 'refresh\n');
  await watch("[...document.querySelectorAll('.file-row')].some(button => button.textContent.includes('refresh marker.txt'))", 'refresh with an image open');
  await delay(500);
  assert.equal(await run('window.previousCanvas.isConnected'), true, 'an unchanged image stays loaded after a refresh');
  unlinkSync(join(repo, 'refresh marker.txt'));
  await watch("![...document.querySelectorAll('.file-row')].some(button => button.textContent.includes('refresh marker.txt'))", 'refresh marker removed');
  const wide = await run(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2401;
    canvas.height = 901;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ff0000';
    context.fillRect(2400, 900, 1, 1);
    return canvas.toDataURL().split(',')[1];
  })()`);
  writeFileSync(join(repo, 'wide.png'), Buffer.from(wide, 'base64'));
  await watch("!!document.querySelector('.file-row[title=\"wide.png\"]')", 'wide image listed');
  await selectFile('wide.png');
  const wideCanvas = "document.querySelector('canvas[aria-label=\"After image\"]')";
  await watch(`${wideCanvas}?.width > 0 && ${wideCanvas}.width < 2401 && !${wideCanvas}.style.visibility &&
    document.querySelector('.image-tools')?.textContent.includes((2401 * 901).toLocaleString() + ' changed pixels')`, 'fit backing dimensions and full count');
  await run("document.querySelector('button[title=\"Actual size\"]').click()");
  await watch(`${wideCanvas}.closest('.image-frame').clientWidth === 2401`, 'full size frame');
  await run(`${wideCanvas}.closest('.image-viewport').scrollTo(99999, 99999)`);
  await watch(`(() => {
    const c = ${wideCanvas};
    return c.width < 2401 && c.height <= 901 && c.style.left !== '0%' &&
      c.getContext('2d').getImageData(c.width - 1, c.height - 1, 1, 1).data[0] === 255;
  })()`, 'panning reveals the final full-resolution pixel');
  await run("window.retiredPreview = [...document.querySelectorAll('.image-panels canvas')]; true");
  unlinkSync(join(repo, 'wide.png'));
  await watch("!document.querySelector('.file-row[title=\"wide.png\"]')", 'wide image removed');
  await watch("window.retiredPreview.length === 2 && window.retiredPreview.every(c => !c.width && !c.height)",
    'unmounted canvases release their backing surfaces');
  await run("delete window.retiredPreview");
  const beforeAudio = 'document.querySelector(\'audio[aria-label="Before audio"]\')';
  const afterAudio = 'document.querySelector(\'audio[aria-label="After audio"]\')';
  await selectFile('sound.wav');
  await watch(`${beforeAudio}?.duration === 2 && ${afterAudio}?.duration === 3`, 'both audio revisions');
  assert.deepEqual(await run("[...document.querySelectorAll('.audio-panels strong')].map(title => title.textContent)"), ['Before', 'After']);
  assert.equal(await run(`${beforeAudio}.paused && ${afterAudio}.paused`), true);
  await run(`${beforeAudio}.play()`, true);
  await watch(`${beforeAudio}.currentTime > 0.25`, 'Before audio playback');
  await run(`${afterAudio}.play()`, true);
  await watch(`${beforeAudio}.paused && !${afterAudio}.paused`, 'After audio pauses Before');
  assert.equal(await run(`${beforeAudio}.currentTime > 0.25`), true);
  await run(`window.previousAudio = ${afterAudio}; true`);
  await selectFile('broken.wav');
  await watch(`${afterAudio}?.hidden && document.querySelector('.audio-panels [role=status]')?.textContent.includes('could not be played')`,
    'decode error for only the After side');
  assert.equal(await run('window.previousAudio.paused && !window.previousAudio.hasAttribute("src")'), true);
  assert.equal(await run(`${beforeAudio}.hidden`), false);
  await run(`${beforeAudio}.play()`, true);
  await selectFile('notes.txt');
  await watch("document.body.innerText.includes('Stage hunk')", 'unstaged text diff');
  await watch(`(() => {
    const widths = [...document.querySelectorAll('.wipe-code')].map(code => code.getBoundingClientRect().width);
    return widths.length === 2 && widths[0] === widths[1];
  })()`, 'every hunk of a file has the same wipe width');
  const textWipe = "document.querySelector('.text-wipe-control')?.value";
  assert.equal(await run(textWipe), '0', 'text wipes start at the left edge');
  writeFileSync(join(repo, 'brand new.txt'), 'brand new\n' + 'middle\n'.repeat(2000) + 'last visible line\n');
  await watch("[...document.querySelectorAll('.file-row')].some(button => button.textContent.includes('brand new.txt'))", 'new text file listed');
  await selectFile('brand new.txt');
  await watch(`document.querySelector('.text-diff')?.textContent.includes('brand new') && ${textWipe} === '0'`, 'new file starts the text wipe on the left');
  await watch("document.querySelector('.windowed') && document.querySelectorAll('.wipe-after tr').length < 300", 'bounded rows in a long hunk');
  await run("document.querySelector('.text-diff').scrollTop = 999999");
  await watch("document.querySelector('.wipe-after').textContent.includes('last visible line')", 'last row of a long diff');
  const pinned = (view, scope) => `(() => {
    const handle = document.querySelector('${scope} .wipe-handle')?.getBoundingClientRect();
    const viewport = document.querySelector('${view}');
    const top = viewport.getBoundingClientRect().top + parseFloat(getComputedStyle(viewport).paddingTop);
    return handle && Math.abs(handle.top - top - 2) < 2 &&
      document.elementFromPoint(handle.x + 11, handle.y + 11)?.closest('.text-wipe-divider') != null;
  })()`;
  await watch(pinned('.text-diff', '.text-diff'), 'long hunk keeps its handle visible and draggable');
  await run("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, ctrlKey: true }))");
  await watch("document.activeElement === document.querySelector('.find-bar input')", 'find bar opened and focused');
  await run(`(() => {
    const input = document.querySelector('.find-bar input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'brand new');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await watch("document.querySelector('.text-diff mark.find-current')?.textContent === 'brand new' && document.querySelector('.text-diff').scrollTop < 200", 'find jumps to an offscreen row');
  await run("document.querySelector('.find-bar input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await watch("!document.querySelector('.find-bar')", 'close long diff search');
  // Compare the index with the working tree, so this file needs no commit.
  const hunkLines = Array.from({ length: 6000 }, (_, index) => 'row ' + index);
  writeFileSync(join(repo, 'many hunks.txt'), hunkLines.join('\n') + '\n');
  command('add', 'many hunks.txt');
  for (let index = 5; index < hunkLines.length; index += 10) hunkLines[index] += ' edited';
  hunkLines[3005] = 'wide ' + 'x'.repeat(900);
  writeFileSync(join(repo, 'many hunks.txt'), hunkLines.join('\n') + '\n');
  const manyRows = "[...document.querySelectorAll('.file-row')].filter(button => button.textContent.includes('many hunks.txt'))";
  await watch(manyRows + '.length === 2', 'staged and unstaged copies listed');
  await run(manyRows + '[1].click()');
  await watch("document.querySelector('.windowed-hunks')?.textContent.includes('row 5 edited')", 'diff with many hunks');
  const wipeWidths = "[...new Set([...document.querySelectorAll('.wipe-code')].map(code => code.getBoundingClientRect().width))]";
  const [fullWidth, ...otherWidths] = await run(wipeWidths);
  assert.ok(fullWidth > 900 * 6 && !otherWidths.length, 'hunks reserve the longest line before it is drawn');
  const wipePane = "document.querySelector('.wipe-view .code-scroll')";
  const wipePoint = `(() => {
    const box = document.querySelector('.wipe-track').getBoundingClientRect();
    const handle = document.querySelector('.text-wipe-divider .wipe-handle').getBoundingClientRect();
    return [handle.x + 11, handle.y + 11, box.left, box.right].map(Math.round);
  })()`;
  assert.equal(await run(textWipe), '0');
  await run("document.querySelector('.text-wipe-control').focus()");
  for (let step = 0; step < 5; step++) pressKey('PageUp');
  await watch(`Number(${textWipe}) > 40`, 'keys move the text divider off the edge');
  const [center, handleY, leftEdge, rightEdge] = await run(wipePoint);
  await watch(`(() => {
    const pane = ${wipePane};
    const divider = document.querySelector('.text-wipe-divider').getBoundingClientRect();
    const bottom = pane.getBoundingClientRect().top + pane.clientHeight;
    return Math.abs(divider.bottom - bottom) < 1 &&
      !document.elementFromPoint(divider.x, bottom + 2)?.closest('.text-wipe-divider');
  })()`, 'the divider and its drag target stop above the horizontal scrollbar');
  await run(`${wipePane}.scrollLeft = 400`);
  const aligned = "[...document.querySelectorAll('.wipe-view .code-scroll')].every(p => p.scrollLeft === 400)";
  await watch(aligned, 'manual horizontal scroll synchronizes hunks');
  assert.equal((await run(wipePoint))[0], center);
  const dragWipe = (type, x) => window.webContents.sendInputEvent({ type, x, y: handleY, button: 'left',
    clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] });
  await run(`${wipePane}.scrollLeft = 0`);
  await watch("[...document.querySelectorAll('.wipe-view .code-scroll')].every(p => p.scrollLeft === 0)", 'return to start');
  dragWipe('mouseDown', center);
  dragWipe('mouseMove', rightEdge - 56);
  await watch(`${wipePane}.scrollLeft > 200`, 'a stationary pointer near the right edge scrolls from the start');
  dragWipe('mouseMove', leftEdge + 56);
  await watch(`${wipePane}.scrollLeft < 150`, 'drag reverses near the left edge');
  dragWipe('mouseUp', leftEdge + 56);
  await run("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
  const released = await run(wipePane + '.scrollLeft');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await run(wipePane + '.scrollLeft'), released, 'release stops scrolling');
  await run("document.querySelector('.text-wipe-control').focus()");
  const beforeArrow = Number(await run(textWipe));
  pressKey('Right');
  await watch(`Number(${textWipe}) > ${beforeArrow}`, 'arrow keys move the text divider');
  await run(`${wipePane}.scrollLeft = 400`);
  await watch(aligned, 'restore horizontal position');
  assert.ok(await run("document.querySelectorAll('.hunk').length < 30"), 'only nearby hunks are drawn');
  const hunkHeight = await run("document.querySelector('.text-diff').scrollHeight");
  await run("document.querySelector('.text-diff').scrollTop = document.querySelector('.text-diff').scrollHeight / 2");
  await watch("document.querySelector('.text-diff').textContent.includes('wide xxx')", 'longest line drawn');
  await watch(aligned, 'newly drawn hunks inherit horizontal scrolling');
  assert.deepEqual(await run(wipeWidths), [fullWidth], 'scrolling keeps every hunk the same width');
  await run("document.querySelector('.text-diff').scrollTop = 9999999");
  await watch("document.querySelector('.text-diff').textContent.includes('row 5995 edited')", 'last of many hunks');
  assert.ok(Math.abs(await run("document.querySelector('.text-diff').scrollHeight") - hunkHeight) <= 2, 'scrolling keeps the diff height');
  await run("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, ctrlKey: true }))");
  await watch("document.activeElement === document.querySelector('.find-bar input')", 'find bar opened for many hunks');
  await run(`(() => {
    const input = document.querySelector('.find-bar input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'row 1005 edited');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await watch(`(() => {
    const mark = document.querySelector('.text-diff mark.find-current')?.getBoundingClientRect();
    const view = document.querySelector('.text-diff').getBoundingClientRect();
    return mark && mark.top >= view.top && mark.bottom <= view.bottom;
  })()`, 'find jumps to a hunk that was not drawn');
  await run("document.querySelector('.find-bar input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await watch("!document.querySelector('.find-bar')", 'close many hunks search');
  command('rm', '--cached', '--force', '--quiet', 'many hunks.txt');
  unlinkSync(join(repo, 'many hunks.txt'));
  await watch(manyRows + '.length === 0', 'many hunks file removed');
  unlinkSync(join(repo, 'brand new.txt'));
  await watch("![...document.querySelectorAll('.file-row')].some(button => button.textContent.includes('brand new.txt'))", 'new text file removed');
  await selectFile('notes.txt');
  await watch(`document.body.innerText.includes('Stage hunk') && ${textWipe} === '0'`, 'modified file starts the text wipe on the left');
  // With focus in the file list, Ctrl+F filters it by name. From the filter, it opens find.
  const ctrlF = "new KeyboardEvent('keydown', { key: 'f', bubbles: true, ctrlKey: true })";
  const type = (selector, value) => run(`(() => {
    const input = document.querySelector('${selector}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const allRows = await run("document.querySelectorAll('.file-row').length");
  await run(`document.querySelector('.file-row').dispatchEvent(${ctrlF})`);
  await watch("document.activeElement === document.querySelector('.file-search input') && !document.querySelector('.find-bar')", 'file filter opened and focused');
  await type('.file-search input', 'NOTES');
  await watch(`document.querySelectorAll('.file-row').length === 1 && document.querySelector('.file-search [role=status]').textContent === '1 of ${allRows}'`, 'files filtered by name');
  await type('.file-search input', 'no such file');
  await watch("document.querySelector('.sidebar-empty')?.textContent.includes('no such file') && !document.querySelector('.file-row')", 'no files match');
  await type('.file-search input', 'notes');
  await watch("document.querySelectorAll('.file-row').length === 1", 'file filter matches again');
  pressKey('Enter');
  await watch("document.activeElement?.matches('.file-row[aria-current=true]') && document.querySelector('.file-heading h2')?.textContent === 'notes.txt'", 'Enter opens the first file');
  await run(`document.activeElement.dispatchEvent(${ctrlF})`);
  await watch("document.activeElement === document.querySelector('.file-search input')", 'file filter focused again');
  await run(`document.activeElement.dispatchEvent(${ctrlF})`);
  await watch("document.activeElement === document.querySelector('.find-bar input')", 'find opened from the file filter');
  // A match in removed text uncovers it, and the divider returns once find closes.
  await type('.find-bar input', 'before');
  await watch(`document.querySelector('.wipe-before mark.find-current')?.textContent === 'before' && ${textWipe} === '100'`, 'a removed match is uncovered');
  pressKey('Escape');
  await watch(`!document.querySelector('.find-bar') && ${textWipe} === '0'`, 'the divider returns to the left');
  await run("document.querySelector('.file-search input').focus()");
  pressKey('Escape');
  await watch(`!document.querySelector('.file-search') && document.querySelectorAll('.file-row').length === ${allRows} && document.activeElement?.matches('.file-row')`, 'file filter closed');
  await run("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, ctrlKey: true }))");
  await watch("document.activeElement === document.querySelector('.find-bar input')", 'find bar opened and focused');
  await run(`(() => {
    const input = document.querySelector('.find-bar input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'AFTER');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await watch("document.querySelector('.text-diff mark.find-current')?.textContent === 'after' && /^1 of \\d/.test(document.querySelector('.find-count').textContent)",
    'find highlights a diff match');
  await run("document.querySelector('[aria-label=\"Only show files with matches\"]').click()");
  await watch("document.querySelectorAll('.file-row').length === 1 && document.querySelector('.file-row strong').textContent === 'notes.txt' && /^1 of \\d+ files$/.test(document.querySelector('.find-files')?.textContent)",
    'find filters the file list to files with matching changes');
  await run("document.querySelector('[aria-label=\"Only show files with matches\"]').click()");
  await watch("document.querySelectorAll('.file-row').length > 1 && !document.querySelector('.find-files')", 'file filter turned off');
  await run("document.querySelector('.find-bar input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await watch("!document.querySelector('.find-bar') && !document.querySelector('mark.find-match')", 'find bar closed');
  await run("[...document.querySelectorAll('button')].find(button => button.textContent === 'Stage hunk').click()");
  await watch("document.body.innerText.includes('Commit 2 files')", 'partial staging over IPC');
  assert.match(command('diff', '--cached'), /\+after/);

  for (const path of batch) writeFileSync(join(repo, path), 'unstaged\n');
  const row = (path, area = 'Unstaged') => `[...document.querySelectorAll('.file-row')].find(button =>
    button.querySelector('strong')?.textContent === ${JSON.stringify(path)} &&
    button.closest('section').querySelector('h3').textContent.startsWith(${JSON.stringify(area)}))`;
  const clickRow = (path, modifier = '', area) => run(`${row(path, area)}.dispatchEvent(new MouseEvent('click', { bubbles: true, ${modifier} }))`);
  const rightClick = path => run(`${row(path)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 200 }))`);
  const shortcut = (key, target = 'document.body', modifiers = 'ctrlKey: true') =>
    run(`${target}.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, ${modifiers} }))`);
  const selected = (paths, area) => paths.map(path => `${row(path, area)}?.getAttribute('aria-pressed') === 'true'`).join(' && ');
  const ready = "document.querySelector('.live-status').textContent === 'Ready'";
  const [a, b, c] = batch;
  await watch(`!!${row(c)}`, 'batch files listed');
  await clickRow(a);
  await clickRow(c, 'shiftKey: true');
  assert.equal(await run(selected(batch)), true);
  await clickRow(c, 'ctrlKey: true');
  await rightClick(c);
  assert.equal(await run("document.querySelectorAll('.file-row[aria-pressed=true]').length"), 1);
  assert.equal(await run(selected([c])), true);
  await shortcut('Escape', "document.querySelector('.file-menu button')", 'ctrlKey: false');
  assert.equal(await run(`document.activeElement === ${row(c)}`), true);
  await clickRow(a);
  await clickRow(b, 'ctrlKey: true');
  await rightClick(a);
  assert.equal(await run(selected([a, b])), true);
  await run("document.querySelector('.file-menu button').click()");
  await watch(`${ready} && ${selected([a, b], 'Staged')}`, 'context menu stages both files and keeps them selected');
  assert.deepEqual(command('diff', '--cached', '--name-only', '--', ...batch).trim().split(/\r?\n/), [a, b]);
  await shortcut('j');
  assert.equal(await run(`!!${confirmation}`), false, 'Ctrl+J on staged files should not open discard');
  await shortcut('t', "document.getElementById('commit-summary')");
  assert.deepEqual(command('diff', '--cached', '--name-only', '--', ...batch).trim().split(/\r?\n/), [a, b]);
  await shortcut('t');
  await watch(`${ready} && ${selected([a, b])}`, 'Ctrl+T unstages both files and keeps them selected');
  await shortcut('t');
  await watch(`${ready} && ${selected([a, b], 'Staged')}`, 'Ctrl+T stages the selected unstaged files');

  // A refresh that read the files before an action can arrive after the action finishes.
  let snapshotRead = false;
  const finished = new Promise(resolve => { actionFinished = resolve; });
  beforeSnapshotReply = async () => {
    beforeSnapshotReply = undefined;
    snapshotRead = true;
    await finished;
    await delay(100); // Let the renderer handle the action's reply first.
  };
  window.webContents.send('refresh');
  await until(() => snapshotRead, 'refresh before Ctrl+T');
  await shortcut('t');
  await finished;
  actionFinished = undefined;
  await watch(`${ready} && ${selected([a, b])}`, 'an outdated refresh keeps the files selected after Ctrl+T');
  await shortcut('t');
  await watch(`${ready} && ${selected([a, b], 'Staged')}`, 'Ctrl+T stages the files again');
  await shortcut('u');
  await watch(`${ready} && ${selected([a, b])}`, 'Ctrl+U unstages the selection');

  writeFileSync(join(repo, a), 'staged\n');
  command('add', '--', a);
  writeFileSync(join(repo, a), 'unstaged\n');
  await watch(`!!${row(a, 'Staged')} && ${selected([a, b])}`, 'staged and unstaged rows for the same file');
  await shortcut('F10', row(a), 'shiftKey: true');
  await run("[...document.querySelectorAll('.file-menu button')].find(button => button.textContent.includes('Discard')).click()");
  await waitForConfirmation('Discard unstaged changes in 2 files?');
  assert.deepEqual((await run(`${confirmation}.querySelector('.confirmation-detail').textContent`)).split('\n\n')[0].split('\n').sort(), [a, b]);
  assert.equal(await run('document.activeElement.textContent'), 'Discard changes');
  pressKey('Escape');
  await watch(ready, 'discard cancelled');
  for (const path of batch) assert.equal(readFileSync(join(repo, path), 'utf8'), 'unstaged\n');
  await shortcut('j');
  await waitForConfirmation('Discard unstaged changes in 2 files?');
  pressKey('Enter');
  await watch(`${ready} && !${row(a)} && !${row(b)}`, 'Ctrl+J discards only the selected unstaged edits');
  assert.equal(readFileSync(join(repo, a), 'utf8'), 'staged\n');
  assert.equal(command('show', ':' + a), 'staged\n');
  assert.equal(readFileSync(join(repo, b), 'utf8'), 'committed\n');
  assert.equal(readFileSync(join(repo, c), 'utf8'), 'unstaged\n');

  const fresh = 'new untracked.txt';
  writeFileSync(join(repo, fresh), 'untracked\n');
  await watch(`!!${row(fresh, 'Untracked')}`, 'new untracked file listed');
  await clickRow('sound.wav');
  await clickRow('added.png', 'shiftKey: true', 'Untracked');
  assert.equal(await run(`${selected(['sound.wav'])} && ${selected(['added.png'], 'Untracked')}`), true);
  await clickRow(c);
  await clickRow(fresh, 'ctrlKey: true', 'Untracked');
  await shortcut('t');
  await watch(`${ready} && ${selected([c, fresh], 'Staged')}`, 'Ctrl+T stages a mixed selection');
  await shortcut('t');
  await watch(`${ready} && ${selected([c])} && ${selected([fresh], 'Untracked')}`, 'Ctrl+T keeps the mixed selection after unstaging');
  await shortcut('F10', row(fresh, 'Untracked'), 'shiftKey: true');
  assert.match(await run("document.querySelector('.file-menu').textContent"), /Discard changes and delete untracked files/);
  await shortcut('Escape', "document.querySelector('.file-menu button')", 'ctrlKey: false');

  await shortcut('j');
  await waitForConfirmation('Discard changes and delete untracked files?');
  const detail = await run(`${confirmation}.querySelector('.confirmation-detail').textContent`);
  assert.match(detail, /Discard unstaged changes in 1 file\nbatch-c\.txt\n\nDelete 1 untracked file\nnew untracked\.txt/);
  await run(`[...${confirmation}.querySelectorAll('button')].find(button => button.textContent === 'Cancel').click()`);
  await watch(ready, 'mixed operation cancelled');
  assert.equal(readFileSync(join(repo, c), 'utf8'), 'unstaged\n');
  assert.equal(readFileSync(join(repo, fresh), 'utf8'), 'untracked\n');
  await shortcut('j');
  await waitForConfirmation('Discard changes and delete untracked files?');
  await acceptConfirmation();
  await watch(`${ready} && !${row(c)} && !${row(fresh, 'Untracked')}`, 'mixed operation confirmed');
  assert.equal(readFileSync(join(repo, c), 'utf8'), 'committed\n');
  assert.throws(() => readFileSync(join(repo, fresh)), { code: 'ENOENT' });
  await clickRow('added.png', '', 'Untracked');
  await shortcut('j');
  await waitForConfirmation('Delete 1 untracked file?');
  pressKey('Enter');
  await watch(`${ready} && !${row('added.png', 'Untracked')}`, 'Ctrl+J deletes an untracked-only selection');
  assert.throws(() => readFileSync(join(repo, 'added.png')), { code: 'ENOENT' });

  mkdirSync(join(repo, 'logs'), { recursive: true });
  for (const path of ['logs/today.log', 'logs/[old].log', 'keep.txt']) writeFileSync(join(repo, path), 'log\n');
  await watch(`!!${row('[old].log', 'Untracked')} && !!${row('keep.txt', 'Untracked')}`, 'log files listed');
  await clickRow('[old].log', '', 'Untracked');
  await run(`${row('[old].log', 'Untracked')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 200 }))`);
  await run("[...document.querySelectorAll('.file-menu button')].find(button => button.textContent === 'Ignore…').click()");
  const ignoreDialog = "document.querySelector('dialog .ignore-dialog')";
  await watch(`${ignoreDialog}?.querySelector('.ignore-patterns').value === '/logs/\\\\[old].log' && ${ignoreDialog}.textContent.includes('Hides 1 untracked file')`,
    'ignore dialog suggests the escaped exact file');
  await run(`[...${ignoreDialog}.querySelectorAll('.ignore-choice label')].find(label => label.textContent.includes('*.log')).click()`);
  await watch(`${ignoreDialog}.querySelector('.ignore-patterns').value === '*.log' && ${ignoreDialog}.textContent.includes('Hides 2 untracked files')`,
    'ignore dialog previews every log file');
  await run(`${ignoreDialog}.querySelector('.primary').click()`);
  await watch(`${ready} && !document.querySelector('dialog .ignore-dialog') && !${row('today.log', 'Untracked')} && !!${row('.gitignore', 'Untracked')}`,
    'ignoring hides the log files');
  assert.equal(readFileSync(join(repo, '.gitignore'), 'utf8'), '*.log\n');
  for (const path of ['.gitignore', 'keep.txt']) rmSync(join(repo, path));
  rmSync(join(repo, 'logs'), { recursive: true });
  await watch(`${ready} && !${row('.gitignore', 'Untracked')} && !${row('keep.txt', 'Untracked')}`, 'ignore test files removed');

  await run("[...document.querySelectorAll('.view-tabs button')].find(button => button.textContent.includes('History')).click()");
  await watch("document.body.innerText.includes('Initial files') && !!document.querySelector('.history-files')", 'commit graph and changed files');
  assert.ok(await run("!!document.querySelector('.commit-row .graph')"));
  const descriptionToggle = "document.querySelector('.description-toggle')";
  assert.equal(await run(`!document.querySelector('.commit-message') && ${descriptionToggle}?.getAttribute('aria-expanded')`), 'false', 'description hidden by default');
  await run(`${descriptionToggle}.click()`);
  await watch(`document.querySelector('.commit-message')?.textContent === 'Seeds the smoke fixtures.' && ${descriptionToggle}.getAttribute('aria-expanded') === 'true'`, 'description shown');
  await run(`${descriptionToggle}.click()`);
  await watch(`!document.querySelector('.commit-message') && localStorage.getItem('history:description') === 'hidden'`, 'description hidden');
  await run(`(() => {
    const files = document.querySelector('.history-files');
    files.value = [...files.options].find(option => option.textContent.includes('sound.wav')).value;
    files.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await watch(`${afterAudio}?.duration === 2 && !${beforeAudio} && document.querySelector('.audio-panels p')?.textContent === 'No file'`,
    'added audio in history');
  const setControl = (selector, value) => run(`(() => {
    const control = document.querySelector(${JSON.stringify(selector)});
    const prototype = control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(control, ${JSON.stringify(value)});
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  })()`);
  const historyFiles = "document.querySelector('.history-files')";
  const historyDiffs = "document.querySelector('.history-diffs')";
  const topFile = path => `${historyFiles}.selectedOptions[0].textContent.includes('${path}') && Math.abs(document.querySelector('[data-path="${path}"]').getBoundingClientRect().top - ${historyDiffs}.getBoundingClientRect().top) < 2`;
  await watch(topFile('sound.wav'), 'dropdown aligned with audio');
  assert.ok(await run("document.querySelectorAll('.history-file').length < 20"));
  // Lay the review out again before the browser reports the scroll, as a late preview does.
  const modeControl = "document.querySelector('.history-file .diff-mode select')";
  await watch(`!!${modeControl}`, 'text preview beside the audio');
  const initialMode = await run(`${modeControl}.value`);
  const chooseTextMode = value => `(() => {
    const control = ${modeControl};
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(control, ${JSON.stringify(value)});
    control.dispatchEvent(new Event('change', { bubbles: true }));
  })()`;
  await run(`${historyDiffs}.scrollTop = 0; ${chooseTextMode('split')}`);
  await watch(`${historyFiles}.selectedIndex === 0 && ${historyDiffs}.scrollTop === 0`, 'manual scrolling survives a new layout');
  await watch(`!!${modeControl}`, 'text preview at the new position');
  await run(chooseTextMode(initialMode));
  await run(`${historyFiles}.value = [...${historyFiles}.options].find(option => option.textContent.includes('sound.wav')).value;
    ${historyFiles}.dispatchEvent(new Event('change', { bubbles: true }))`);
  await watch(topFile('sound.wav'), 'dropdown aligned after manual scrolling');
  await run(`${historyDiffs}.scrollTop = 0`);
  await watch(`${historyFiles}.selectedIndex === 0`, 'dropdown tracks manual scrolling');
  await run("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, ctrlKey: true }))");
  await watch("!!document.querySelector('.find-bar input')", 'history find');
  await setControl('.find-bar input', 'smoke fixtures');
  await watch("document.querySelector('.commit-message mark.find-current')?.textContent === 'smoke fixtures'", 'find reveals a hidden description');
  await setControl('.find-bar input', 'waypoint');
  await watch("document.querySelector('.find-count').textContent === '1 of 2' && !document.querySelector('.commit-message')", 'description hidden again without a match');
  const currentMatch = "document.querySelector('.history-file mark.find-current')?.closest('.history-file').dataset.path";
  await watch(currentMatch + " === 'src/trail-00.txt'", 'first matching file');
  await run("document.querySelector('[aria-label=\"Next match\"]').click()");
  const matchInView = `(() => {
    const mark = document.querySelector('.history-file mark.find-current')?.getBoundingClientRect();
    const pane = ${historyDiffs}.getBoundingClientRect();
    return mark && mark.top >= pane.top && mark.bottom <= pane.bottom;
  })()`;
  await watch(currentMatch + " === 'src/trail-30.txt' && " + matchInView, 'jump to unloaded match');
  const trailView = '.history-file[data-path="src/trail-30.txt"]';
  await run(`document.querySelector('${trailView} .wipe-code').scrollIntoView(); ${historyDiffs}.scrollTop += 500`);
  await watch(pinned('.history-diffs', trailView), 'history keeps the handle at the top of its own scroller');
  await settleScroll();
  await run("document.querySelector('[aria-label=\"Previous match\"]').click()");
  await watch(currentMatch + " === 'src/trail-00.txt' && " + matchInView, 'previous file match');
  await run("document.querySelector('[aria-label=\"Only show files with matches\"]').click()");
  await watch(`${historyFiles}.options.length === 2 && document.querySelectorAll('.history-file .text-diff').length === 2`, 'filter history files');
  await run("document.querySelector('[aria-label=\"Only show files with matches\"]').click()");
  await run("document.querySelector('[aria-label=\"Close find\"]').click()");
  const editor = "document.querySelector('.tag-editor')";
  // Canceling a remote action refreshes tag status and briefly disables the buttons.
  const clickTagButton = (label, scope = '.tag-editor') => watch(`(() => {
    const button = [...document.querySelectorAll('${scope} button')]
      .find(item => item.textContent === ${JSON.stringify(label)});
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`, label + ' available');
  await clickTagButton('Edit Tags', '.file-actions');
  await watch(`${editor}?.textContent.includes('No local tags')`, 'empty tag editor');
  await setControl('.tag-editor input', 'smoke-v1');
  await run(`${editor}.querySelector('form button').click()`);
  const tagState = state => watch(`${editor}?.querySelector('.tag-status')?.textContent === ${JSON.stringify(state)}`, state);
  await tagState('Not pushed');
  await run(`${editor}.querySelector('.manage-list button').click()`);
  await watch(`${editor}.textContent.includes('Pushed smoke-v1 to origin') && ${ready}`, 'push tag from History');
  await tagState('Pushed');
  await setControl('.tag-remote', 'secondary');
  await tagState('Not pushed');
  await run(`${editor}.querySelector('.modal-actions button').click()`);
  const branchMenu = "document.querySelector('.repo-toolbar details.menu:not(.worktrees)')";
  await run(`${branchMenu}.querySelector('summary').click()`);
  await watch(`${branchMenu}.open`, 'branch menu opens');
  await run("document.querySelector('.sync-actions').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  await watch(`!${branchMenu}.open`, 'clicking outside closes the branch menu');
  await run(`${branchMenu}.querySelector('summary').click()`);
  await clickTagButton('Edit Tags', '.repo-toolbar');
  await tagState('Pushed');
  await run(`${editor}.querySelector('.modal-actions button').click()`);
  const startBranch = command('branch', '--show-current').trim();
  const startHead = command('rev-parse', 'HEAD').trim();
  for (let index = 1; index <= 8; index++) command('branch', 'listed/' + index);
  const longBranch = 'listed/' + 'long-prefix-'.repeat(6) + 'ending';
  command('branch', longBranch);
  command('update-ref', 'refs/remotes/origin/listed/9', 'HEAD');
  await run(`document.querySelector('[aria-label="Refresh repository"]').click()`);
  const refList = title => `document.querySelector('.ref-list[aria-label="${title}"]')`;
  const refNames = title => `[...(${refList(title)}?.querySelectorAll('.ref-rows button') ?? [])].map(button => button.textContent)`;
  const chooseRef = async (title, query, name) => {
    await run(`${branchMenu}.querySelector('summary').click()`);
    await watch(`${ready} && !!${refList(title)}`, title + ' list');
    await setControl(`.ref-list[aria-label="${title}"] input`, query);
    await watch(`JSON.stringify(${refNames(title)}) === ${JSON.stringify(JSON.stringify([name]))}`, 'filtered ' + title);
    await run(`${refList(title)}.querySelector('.ref-rows button').click()`);
    await watch(`${ready} && !${branchMenu}.open`, 'switch to ' + name);
  };
  await run(`${branchMenu}.querySelector('summary').click()`);
  await watch(`${refNames('Branches')}.includes('listed/8')`, 'branch list');
  assert.equal(await run(`${refNames('Branches')}[0]`), startBranch);
  assert.equal(await run(`document.activeElement === ${refList('Branches')}.querySelector('input')`), true);
  const shownRows = await run(`(() => { const list = ${refList('Branches')}.querySelector('.ref-rows'); return list.clientHeight / list.firstChild.offsetHeight; })()`);
  assert.ok(shownRows >= 4.9 && shownRows <= 5.1, 'shows about five branches, not ' + shownRows);
  assert.deepEqual(await run(`(() => {
    const label = [...${refList('Branches')}.querySelectorAll('.menu-label')].find(item => item.textContent === '${longBranch}');
    const text = document.createTreeWalker(label, NodeFilter.SHOW_TEXT).nextNode();
    const box = label.getBoundingClientRect();
    const shown = index => {
      const range = document.createRange();
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      const letter = range.getBoundingClientRect();
      return letter.width > 0 && letter.left >= box.left - 1 && letter.right <= box.right + 1;
    };
    return [shown(0), shown(text.length - 1)];
  })()`), [false, true], 'a long branch name is cut off at the front');
  await run(`${branchMenu}.querySelector('summary').click()`);
  await chooseRef('Branches', 'ED/7', 'listed/7');
  assert.equal(command('branch', '--show-current').trim(), 'listed/7');
  await run(`${branchMenu}.querySelector('summary').click()`);
  await watch(`${refNames('Branches')}.includes('listed/8')`, 'branch list on another branch');
  assert.deepEqual(await run(`${refNames('Branches')}.slice(0, 2)`), [startBranch, 'listed/7']);
  await run(`${branchMenu}.querySelector('summary').click()`);
  await chooseRef('Remote branches', 'ED/9', 'origin/listed/9');
  assert.equal(command('rev-parse', '--abbrev-ref', 'HEAD@{upstream}').trim(), 'origin/listed/9');
  await chooseRef('Tags', 'smoke', 'smoke-v1');
  assert.equal(command('branch', '--show-current').trim(), '');
  await chooseRef('Branches', startBranch, startBranch);
  assert.equal(command('branch', '--show-current').trim(), startBranch);
  assert.equal(command('rev-parse', 'HEAD').trim(), startHead);
  for (let index = 1; index <= 9; index++) command('branch', '-D', 'listed/' + index);
  command('branch', '-D', longBranch);
  command('update-ref', '-d', 'refs/remotes/origin/listed/9');
  await run(`${branchMenu}.querySelector('summary').click()`);
  await clickTagButton('Edit Tags', '.repo-toolbar');
  await tagState('Pushed');
  const deleteTag = () => run(`${editor}.querySelector('.danger').click()`);
  await deleteTag();
  await waitForConfirmation('Delete local tag?');
  await run(`${confirmation}.querySelector('.modal-actions button').click()`);
  await watch(`${ready} && !${confirmation}`, 'cancel tag deletion');
  assert.equal(command('tag', '--list').trim(), 'smoke-v1');
  await deleteTag();
  await waitForConfirmation('Delete local tag?');
  await acceptConfirmation();
  await watch(`${editor}.textContent.includes('No local tags')`, 'delete local tag');
  assert.equal(command('--git-dir', join(root, 'origin.git'), 'tag', '--list').trim(), 'smoke-v1');
  await run(`${editor}.querySelector('.modal-actions button').click()`);
  const oldCommit = command('commit-tree', 'HEAD^{tree}', '-m', 'Earlier release').trim();
  command('tag', 'move-me', oldCommit);
  command('push', 'origin', 'refs/tags/move-me');
  await clickTagButton('Edit Tags', '.file-actions');
  await watch(`${editor}?.querySelector('.move-tag select')?.options.length === 2`, 'tag on another commit');
  await setControl('.move-tag select', 'refs/tags/move-me:' + oldCommit);
  await run(`${editor}.querySelector('.move-tag button').click()`);
  await tagState('Different on remote');
  const updateTag = async () => {
    await clickTagButton('Update remote tag');
    await waitForConfirmation('Update remote tag?');
    assert.ok(await run(`${confirmation}.textContent.includes('${oldCommit.slice(0, 12)}')`));
  };
  await updateTag();
  pressKey('Escape');
  await watch(`${ready} && !${confirmation}`, 'cancel remote update');
  assert.equal(command('--git-dir', join(root, 'origin.git'), 'rev-parse', 'move-me').trim(), oldCommit);
  await tagState('Different on remote');
  await updateTag();
  await acceptConfirmation();
  await tagState('Pushed');
  assert.equal(command('--git-dir', join(root, 'origin.git'), 'rev-parse', 'move-me'), command('rev-parse', 'HEAD'));
  const deleteRemote = async () => {
    await clickTagButton('Delete from remote');
    await waitForConfirmation('Delete remote tag?');
    assert.ok(await run(`${confirmation}.textContent.includes('Delete move-me from origin')`));
  };
  await deleteRemote();
  pressKey('Escape');
  await watch(`${ready} && !${confirmation}`, 'cancel remote deletion');
  await tagState('Pushed');
  await deleteRemote();
  await acceptConfirmation();
  await tagState('Not pushed');
  assert.equal(command('rev-parse', 'move-me'), command('rev-parse', 'HEAD'));
  assert.equal(command('--git-dir', join(root, 'origin.git'), 'tag', '--list').trim(), 'smoke-v1');
  const startRename = async () => {
    await run(`[...${editor}.querySelectorAll('.manage-list button')].find(button => button.textContent === 'Rename').click()`);
    await watch("document.querySelector('.rename-tag input')?.value === 'move-me'", 'rename prefilled');
  };
  await startRename();
  await run("document.querySelector('.rename-tag button[type=button]').click()");
  await watch("!document.querySelector('.rename-tag')", 'rename canceled');
  await startRename();
  await setControl('.rename-tag input', 'smoke-v1');
  await watch("document.querySelector('.rename-tag button.primary')?.disabled === false", 'rename available');
  await run("document.querySelector('.rename-tag button.primary').click()");
  await tagState('Pushed');
  assert.equal(command('tag', '--list').trim(), 'smoke-v1');
  await run(`${editor}.querySelector('.modal-actions button').click()`);
  await setControl('.history-search select', 'message');
  await setControl('.history-search input', 'no such commit');
  await watch("!document.querySelector('.commit-row') && document.querySelector('.history-list').textContent.includes('No commits found')",
    'history search with no matches');
  await setControl('.history-search input', 'INITIAL');
  await watch("document.querySelectorAll('.commit-row').length === 1 && document.querySelector('.commit-row strong').textContent === 'Initial files' && document.querySelector('.find-bar input')?.value === 'INITIAL'",
    'history searched in Git and the term carried into find');
  await setControl('.history-search input', '');
  await setControl('.history-search select', 'loaded');
  await run("document.querySelector('.find-bar input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await watch("document.querySelectorAll('.commit-row').length === 1 && !document.querySelector('.find-bar') && document.querySelector('.history-search input').placeholder === 'Search loaded commits'",
    'history search cleared');

  const syncButton = label => `[...document.querySelectorAll('.sync-actions button')].find(b => b.textContent.trim().startsWith('${label}'))`;
  const remoteForm = title => `document.querySelector('dialog[open][aria-label="${title}"]')`;
  const holdOption = held => run(`window.dispatchEvent(new KeyboardEvent('${held ? 'keydown' : 'keyup'}', { key: 'Alt', altKey: ${held} }))`);
  const chooseSecondary = async (label, title) => {
    await watch(ready, 'ready to ' + label);
    await holdOption(true);
    await watch(`${syncButton(label)}?.disabled === false && ${syncButton(label)}.hasAttribute('data-alternate')`, label + ' marked with Option held');
    await run(`${syncButton(label)}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))`);
    await holdOption(false);
    await watch("!document.querySelector('[data-alternate]')", 'marks cleared with Option released');
    await watch(`!!${remoteForm(title)}`, title);
    await setControl('dialog[open] select', 'secondary');
    await run(`${remoteForm(title)}.querySelector('button.primary').click()`);
    await watch(`!${remoteForm(title)} && ${ready}`, title + ' finished');
    assert.equal(await run("document.querySelector('.error-bar')?.textContent ?? ''"), '');
  };
  const smokeBranch = command('branch', '--show-current').trim();
  const smokeHead = command('rev-parse', 'HEAD').trim();
  const previousUpstream = command('for-each-ref', '--format=%(upstream)', 'refs/heads/' + smokeBranch).trim();
  command('push', 'secondary', 'HEAD:refs/heads/' + smokeBranch);
  command('update-ref', '-d', `refs/remotes/secondary/${smokeBranch}`);
  await chooseSecondary('Fetch', 'Fetch from remote');
  assert.equal(command('rev-parse', `refs/remotes/secondary/${smokeBranch}`).trim(), smokeHead);
  assert.equal(previousUpstream, '');
  await watch(`${syncButton('Pull')}.disabled`, 'Pull unavailable without an upstream');
  await chooseSecondary('Pull', 'Pull from remote');
  command('push', '-u', 'origin', smokeBranch);
  command('push', 'secondary', '--delete', smokeBranch);
  await run("document.querySelector('[aria-label=\"Refresh repository\"]').click()");
  await watch(`${syncButton('Push to origin')}?.disabled === false`, 'usual push destination');
  await chooseSecondary('Push', 'Push to remote');
  assert.equal(command('--git-dir', join(root, 'secondary.git'), 'rev-parse', smokeBranch).trim(), smokeHead);
  assert.equal(command('for-each-ref', '--format=%(upstream:short)', 'refs/heads/' + smokeBranch).trim(), 'origin/' + smokeBranch);
  command('push', 'secondary', 'HEAD:refs/heads/main');
  // The action needs a clean tree, so set the fixture's changes aside while it runs.
  const fixtureStatus = command('status', '--porcelain');
  command('stash', 'push');
  await run("document.querySelector('[aria-label=\"Refresh repository\"]').click()");
  await watch(ready, 'ready to update from a chosen remote');
  await run("document.querySelector('.agent-menu summary').click()");
  const updateItem = "[...document.querySelectorAll('.agent-menu .popover button')].find(b => b.textContent.startsWith('Update from main'))";
  await watch(`${updateItem}?.disabled === false`, 'Update from main available');
  await holdOption(true);
  await watch(`${updateItem}.hasAttribute('data-alternate')`, 'Update from main marked with Option held');
  await holdOption(false);
  await watch("!document.querySelector('[data-alternate]')", 'Update from main mark cleared');
  await run(`${updateItem}.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))`);
  await watch(`!!${remoteForm('Update from main')}`, 'remote picker for Update from main');
  await setControl('dialog[open] select', 'secondary');
  await run(`${remoteForm('Update from main')}.querySelector('button.primary').click()`);
  await watch("!!document.querySelector('.agent-bar[data-status=done]')", 'update from the chosen remote');
  assert.match(await run("document.querySelector('.agent-bar').textContent"), /git fetch secondary main/);
  await run("document.querySelector('[aria-label=\"Dismiss agent result\"]').click()");
  await watch(`!document.querySelector('.agent-bar') && ${ready}`, 'chosen remote update dismissed');
  command('stash', 'pop', '--index');
  assert.equal(command('status', '--porcelain'), fixtureStatus);
  await run("document.querySelector('[aria-label=\"Refresh repository\"]').click()");
  await watch(ready, 'fixture changes restored');
  const blastNote = text => watch(`document.querySelector('.blast-panel .blast-note')?.textContent.includes(${JSON.stringify(text)})`, text);
  await run("document.querySelector('#review-tab-blast').click()");
  await blastNote('main is the main branch');
  await setControl('.blast-compare select', 'remote:secondary');
  await blastNote('main has no commits that aren’t on secondary/main');
  await setControl('.blast-compare select', '');
  await blastNote('main is the main branch');
  await run("document.querySelector('#review-tab-diff').click()");

  const http = createServer((_request, response) => {
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Warden smoke"' });
    response.end();
  });
  try {
    await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
    const clone = join(root, 'clone');
    mkdirSync(clone);
    const url = 'http://127.0.0.1:' + http.address().port + '/private.git';
    await run('window.authResult = window.warden.open(' + JSON.stringify(clone) + ', "clone", ' +
      JSON.stringify(url) + ').then(() => "", error => error.message); true');
    await waitForConfirmation('Clone this repository?');
    await acceptConfirmation();
    await watch("!!document.querySelector('dialog[aria-label=\"Git authentication\"]')", 'Git askpass prompt');
    await run("document.querySelector('dialog[aria-label=\"Git authentication\"] button[aria-label=\"Close dialog\"]').click()");
    const failure = await run('window.authResult');
    assert.match(failure, /could not read Username|terminal prompts disabled|authentication/i);
  } finally {
    http.close();
  }

  for (const name of [missingName, closedName, activeName]) {
    selectedDirectory = join(root, name);
    mkdirSync(selectedDirectory);
    git(['init', '-b', 'main'], selectedDirectory);
    await watch("!document.querySelector('.new-tab').disabled", 'open tab button available');
    await run("document.querySelector('.new-tab').click()");
    await waitForConfirmation('Trust this repository?');
    await acceptConfirmation();
    await watch(`${activeTab} === ${JSON.stringify(name)} && !!document.querySelector('.repo-toolbar')`, 'new tab active');
  }
  await run(`${tabButton(closedName)}.closest('.repo-tab').querySelector('.close-tab').click()`);
  assert.deepEqual(await run(tabNames), [repoName, missingName, activeName]);

  const beginDrag = () => run(`(() => {
    window.tabDrag = new DataTransfer();
    const source = ${tabButton(missingName)};
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.tabDrag }));
    const target = ${tabButton(repoName)};
    target.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer: window.tabDrag,
      clientX: target.getBoundingClientRect().left + 2,
    }));
  })()`);
  const endDrag = () => run(`${tabButton(missingName)}.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.tabDrag }))`);
  await beginDrag();
  await watch("!!document.querySelector('[data-drop-edge=before]')", 'drag insertion marker');
  await endDrag();
  assert.deepEqual(await run(tabNames), [repoName, missingName, activeName]);
  await beginDrag();
  await run(`(() => {
    const target = ${tabButton(repoName)};
    target.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: window.tabDrag,
      clientX: target.getBoundingClientRect().left + 2,
    }));
  })()`);
  assert.deepEqual(await run(tabNames), [missingName, repoName, activeName]);
  await run(`${tabButton(repoName)}.dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, ctrlKey: true, shiftKey: true, key: 'ArrowLeft',
  }))`);
  assert.deepEqual(await run(tabNames), [repoName, missingName, activeName]);
  assert.equal(await run('document.activeElement.querySelector(".repo-tab-name").textContent'), repoName);
  await run(`${tabButton(repoName)}.dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, ctrlKey: true, shiftKey: true, key: 'ArrowRight',
  }))`);
  assert.equal(await run(activeTab), activeName, 'reordering should preserve the active repository');
  await until(async () => {
    const workspace = await run('window.warden.workspace()');
    return workspace.paths.join('|') === [missingRepo, repo, join(root, activeName)].join('|') &&
      workspace.activePath === join(root, activeName);
  }, 'tab order and active tab saved');

  // Going back to a tab draws its last view in the next frame, then picks up what changed in the meantime.
  const nextFrame = async name => {
    await selectTab(name);
    return run(`new Promise(resolve => requestAnimationFrame(() => resolve({
      loading: [...document.querySelectorAll('.empty h2, .sidebar-empty')].map(item => item.textContent).filter(text => text.startsWith('Loading')),
      files: [...document.querySelectorAll('.sidebar .file-row strong')].map(item => item.textContent),
      diff: document.querySelector('.text-diff')?.textContent ?? '',
    })))`);
  };
  await selectTab(missingName);
  await watch("!!document.querySelector('.repo-toolbar')", 'clean repository');
  assert.deepEqual(await nextFrame(activeName), { loading: [], files: [], diff: '' });
  writeFileSync(join(missingRepo, 'away.txt'), 'written while away\n');
  assert.deepEqual(await nextFrame(missingName), { loading: [], files: [], diff: '' });
  await watch("document.querySelector('.text-diff')?.textContent.includes('written while away')", 'change made while the tab was in the background');
  await selectTab(activeName);
  const returned = await nextFrame(missingName);
  assert.deepEqual([returned.loading, returned.files], [[], ['away.txt']]);
  assert.match(returned.diff, /written while away/);
  rmSync(join(missingRepo, 'away.txt'));

  // Image comparisons come back with the same pixels, although their files are decoded again.
  const drawnImages = "[...document.querySelectorAll('.image-panels canvas')].map(canvas => canvas.style.visibility + canvas.width + canvas.toDataURL())";
  const imageReturns = async label => {
    await watch("(() => { const drawn = [...document.querySelectorAll('.image-panels canvas')]; return drawn.length === 2 && drawn.every(canvas => canvas.width > 1 && !canvas.style.visibility); })()", label + ' drawn');
    await settleScroll();
    const before = await run(drawnImages);
    assert.notEqual(before[0], before[1], 'the diff differs from the added image');
    await selectTab(activeName);
    await watch("!!document.querySelector('.repo-toolbar') && !document.querySelector('.image-panels')", 'tab without images');
    const [loading, after] = await run(`(${tabButton(missingName)}.click(), new Promise(resolve => requestAnimationFrame(() =>
      resolve([[...document.querySelectorAll('.empty.loading h2')].map(item => item.textContent), ${drawnImages}]))))`);
    assert.deepEqual(loading, [], label + ' returns without loading');
    assert.ok(JSON.stringify(after) === JSON.stringify(before), label + ' returns with the same pixels');
    await delay(500);
    assert.ok(JSON.stringify(await run(drawnImages)) === JSON.stringify(before), label + ' keeps its pixels once decoded again');
    // The decoder must be answering again, not only the kept picture.
    const width = "document.querySelector('.image-panels canvas').width";
    const fitted = await run(width);
    await run("document.querySelector('[aria-label=\"Zoom out\"]').click()");
    await watch(`${width} !== ${fitted} && !document.querySelector('.image-panels canvas').style.visibility`, label + ' redraws after zooming');
    await run("document.querySelector('[aria-label=\"Fit images\"]').click()");
    await watch(`${width} === ${fitted}`, label + ' fits again');
  };
  copyFileSync(join(__dirname, '../assets/icon.png'), join(missingRepo, 'away.png'));
  await selectTab(missingName);
  await imageReturns('Changed image');
  git(['-C', missingRepo, 'add', 'away.png']);
  git(['-C', missingRepo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'Add image']);
  await run("document.querySelector('.view-tabs button:last-child').click()");
  await watch("!!document.querySelector('.history-file .image-panels')", 'image in History');
  await imageReturns('Image in History');
  await run("document.querySelector('.view-tabs button').click()");
  await selectTab(activeName);
  await watch("!!document.querySelector('.repo-toolbar')", 'original tab active again');

  const activeFolder = join(root, activeName);
  const inActive = (...args) => git(['-C', activeFolder, ...args]);
  inActive('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'Base');
  inActive('worktree', 'add', '-b', 'feature/test', linkedFolder);
  const unavailable = join(root, 'Unavailable worktree');
  inActive('worktree', 'add', '--detach', unavailable);
  renameSync(unavailable, join(root, 'moved worktree'));
  writeFileSync(join(activeFolder, 'edit.txt'), 'original edit');
  writeFileSync(join(linkedFolder, 'edit.txt'), 'linked edit\n'.repeat(180));
  const setDraft = value => run(`(() => {
    const input = document.querySelector('#commit-summary');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const chooseTree = async (folder, status) => {
    await run("document.querySelector('.branch-context').click()");
    const button = `[...document.querySelectorAll('.worktrees button')].find(item => item.title === ${JSON.stringify(folder)})`;
    await watch(`[...document.querySelectorAll('.worktrees button')].some(item =>
      item.title === ${JSON.stringify(unavailable)} && item.disabled && item.textContent.includes('Unavailable'))`, 'missing worktree disabled');
    await until(() => run(`(() => {
      const row = (${button});
      if (!row || row.disabled || !row.textContent.includes(${JSON.stringify(status)})) return false;
      const started = performance.now(), frames = window.switchFrames = { loading: [], dimmed: 0 };
      (function sample() {
        if (window.switchFrames !== frames) return;
        // A slow switch is meant to look busy, so only its start has to stay undimmed.
        if (performance.now() - started < 250 && document.querySelector('.commit-form .primary:disabled')) frames.dimmed++;
        frames.loading.push(...[...document.querySelectorAll('.empty.loading h2')].map(item => item.textContent));
        requestAnimationFrame(sample);
      })();
      row.click();
      return true;
    })()`), 'choose worktree ' + folder);
  };
  const waitTree = (folder, draft) => watch(`document.querySelector('.branch-context small')?.textContent === ${JSON.stringify(folder)}
    && document.querySelector('#commit-summary')?.value === ${JSON.stringify(draft)}
    && document.querySelector('.shell').getAttribute('aria-busy') === 'false'`, 'selected worktree ' + folder);
  const generated = activeFolder + '-feature-generated';
  const createDialog = "document.querySelector('dialog[aria-label=\"Create worktree\"]')";
  const removeDialog = "document.querySelector('dialog[aria-label=\"Remove worktree\"]')";
  const openCreate = async () => {
    await run("document.querySelector('.branch-context').click()");
    await watch("!!document.querySelector('.worktrees header button:enabled')", 'create available');
    await run("document.querySelector('.worktrees header button').click()");
    await watch(`!!${createDialog}?.open`, 'create dialog');
  };
  const openRemoval = async () => {
    await run("document.querySelector('.branch-context').click()");
    const actions = "document.querySelector('.tree-more[aria-label=\"Actions for feature/generated\"]')";
    await watch(`!!${actions}`, 'linked worktree actions');
    await run(`${actions}.click()`);
    await watch("!!document.querySelector('.tree-actions button:enabled')", 'remove enabled');
    await run("document.querySelector('.tree-actions button').click()");
    await watch(`!!${removeDialog}?.open`, 'removal dialog');
  };
  await watch("!!document.querySelector('.repo-toolbar') && document.querySelector('.statusbar').textContent.includes('Ready')", 'ready');
  await openCreate();
  await run(`(() => {
    const field = ${createDialog}.querySelector('input[placeholder]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'feature/generated');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await watch(`document.querySelector('#tree-folder').value === ${JSON.stringify(generated)}`, 'suggested sibling folder');
  await run(`${createDialog}.querySelector('.primary').click()`);
  await waitTree(generated, '');
  // Reopen from the linked folder so removing it must also repair the saved tab path.
  await run(`${tabButton(activeName)}.closest('.repo-tab').querySelector('.close-tab').click()`);
  selectedDirectory = generated;
  await run("document.querySelector('.new-tab').click()");
  await waitTree(generated, '');
  assert.equal((await run('window.warden.workspace()')).activePath, generated);
  await setDraft('Draft to remove');
  writeFileSync(join(generated, '.gitignore'), '.env\n');
  inActive('config', 'user.name', 'Test');
  inActive('config', 'user.email', 'test@example.org');
  git(['-C', generated, 'add', '.gitignore']);
  git(['-C', generated, 'commit', '-m', 'Ignore local files']);
  writeFileSync(join(generated, '.env'), 'local');
  await openRemoval();
  assert.ok(await run(`${removeDialog}.textContent.includes('unfinished commit') && ${removeDialog}.textContent.includes('.env')`));
  assert.ok(await run(`${removeDialog}.querySelector('.danger').disabled`));
  await run(`${removeDialog}.querySelector('.modal-actions button').click()`);
  await waitTree(generated, 'Draft to remove');
  await openRemoval();
  await run(`${removeDialog}.querySelector('input[type=checkbox]').click()`);
  await run(`${removeDialog}.querySelector('.danger').click()`);
  await waitTree(activeFolder, '');
  assert.equal((await run('window.warden.workspace()')).activePath, activeFolder);
  assert.equal(inActive('branch', '--list', 'feature/generated').toString().trim(), 'feature/generated');
  assert.equal(await run("JSON.stringify(localStorage).includes('Draft to remove')"), false);
  inActive('merge', '--ff-only', 'feature/generated');
  await watch("!!document.querySelector('.repo-toolbar')", 'main after merge');
  await openCreate();
  await run(`${createDialog}.querySelector('.segmented button:last-child').click()`);
  await watch(`${createDialog}.querySelector('select')?.value === 'feature/generated'`, 'available branch');
  await run(`${createDialog}.querySelector('input[type=checkbox]').click()`);
  await run(`${createDialog}.querySelector('.primary').click()`);
  await watch(`!${createDialog}`, 'created without switching');
  await waitTree(activeFolder, '');
  await openRemoval();
  await run(`${removeDialog}.querySelector('input[type=checkbox]').click()`);
  await run(`${removeDialog}.querySelector('.danger').click()`);
  await waitTree(activeFolder, '');
  assert.equal(inActive('branch', '--list', 'feature/generated').toString().trim(), '');
  console.log('Worktree creation, cancellation, ignored files, draft cleanup and branch deletion passed.');
  const treeTitles = "JSON.stringify([...document.querySelectorAll('.tree-choice')].map(item => item.title))";
  const filterTrees = async (query, folders) => {
    await setControl('.worktrees input', query);
    await watch(`${treeTitles} === ${JSON.stringify(JSON.stringify(folders))}`, 'worktrees matching ' + query);
  };
  await run("document.querySelector('.branch-context').click()");
  await watch("document.querySelectorAll('.tree-choice').length === 3", 'every worktree listed');
  assert.ok(await run("document.activeElement === document.querySelector('.worktrees input')"), 'worktree filter focused');
  await filterTrees(' FEATURE/T', [linkedFolder]);
  await filterTrees('unavailable WORK', [unavailable]);
  await filterTrees('no such tree', []);
  assert.ok(await run("document.querySelector('.tree-rows').textContent.includes('No worktrees match “no such tree”')"));
  await run("document.querySelector('.branch-context').click()");
  await watch("!document.querySelector('.worktrees').open && !document.querySelector('.worktrees input')", 'worktree menu closed');
  // Reopening here starts with an empty filter, so the unavailable worktree is listed again.
  await setDraft('Main draft');
  await chooseTree(linkedFolder, 'Trust required');
  await waitForConfirmation('Trust this repository?');
  pressKey('Escape');
  await waitTree(activeFolder, 'Main draft');
  await chooseTree(linkedFolder, 'Trust required');
  await waitForConfirmation('Trust this repository?');
  await acceptConfirmation();
  await waitTree(linkedFolder, '');
  await setDraft('Linked draft');
  await watch("document.querySelector('.text-diff')?.textContent.includes('linked edit')", 'linked diff');
  const textMode = value => run(`(() => {
    const mode = document.querySelector('.diff-mode select');
    mode.value = '${value}';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await watch("document.querySelector('.diff-mode select')?.value === 'wipe' && document.querySelectorAll('.wipe-layer').length === 2", 'default text wipe');
  await textMode('split');
  await watch("!!document.querySelector('.split-code')", 'split diff selected');
  await run("document.querySelector('.text-diff').scrollTop = 300");
  await chooseTree(activeFolder, '1 change');
  await waitTree(activeFolder, 'Main draft');
  await watch("document.querySelector('.text-diff')?.textContent.includes('original edit')", 'original diff');
  await chooseTree(linkedFolder, '1 change');
  await waitTree(linkedFolder, 'Linked draft');
  await watch("!!document.querySelector('.split-code')", 'remembered split diff');
  assert.deepEqual(await run('window.switchFrames'), { loading: [], dimmed: 0 }, 'returning to a worktree does not flicker');
  assert.deepEqual(await run(tabNames), [missingName, repoName, activeName]);
  await watch("document.querySelector('.text-diff')?.scrollTop === 300", 'diff scroll restored');

  // Requests from the git-warden command arrive from a second instance and answer on a socket.
  let requests = 0;
  const openFromCommand = (path, branch, review = {}) => new Promise((accept, reject) => {
    const name = 'warden-open-' + process.pid + '-' + requests++;
    const reply = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(require('node:os').tmpdir(), name);
    const server = createSocketServer(socket => {
      let packet = '';
      socket.on('data', data => { packet += data; });
      socket.on('end', () => { server.close(); accept(JSON.parse(packet)); });
    });
    server.once('error', reject);
    server.listen(reply, () => app.emit('second-instance', {}, [], root, { request: { path, branch, ...review, reply } }));
  });
  const currentBranch = "document.querySelector('.branch-menu .menu-label')?.textContent";
  assert.deepEqual(await openFromCommand(activeFolder), { path: activeFolder });
  await waitTree(activeFolder, 'Main draft');
  assert.deepEqual(await openFromCommand(activeFolder, 'feature/test'), { path: linkedFolder }, 'a branch opens its worktree');
  await waitTree(linkedFolder, 'Linked draft');
  inActive('branch', 'from-command');
  assert.deepEqual(await openFromCommand(activeFolder, 'from-command'), { path: activeFolder }, 'other branches switch the folder');
  await watch(`${currentBranch} === 'from-command'`, 'switched branch');
  assert.match((await openFromCommand(activeFolder, 'no-such-branch')).error, /no-such-branch/);
  await watch("document.querySelector('.error-bar')?.textContent.includes('no-such-branch')", 'command error in the window');
  await run("document.querySelector('[aria-label=\"Dismiss error\"]').click()");
  assert.ok((await openFromCommand(join(root, 'nowhere'))).error);
  await run("document.querySelector('.settings-button').click()");
  let answered = false;
  const queued = openFromCommand(activeFolder, 'main').finally(() => { answered = true; });
  const last = openFromCommand(linkedFolder, 'feature/test');
  await delay(500);
  assert.equal(answered, false, 'requests wait for an open dialog');
  await run("document.querySelector('dialog[open] [aria-label=\"Close dialog\"]').click()");
  assert.deepEqual(await queued, { path: activeFolder });
  assert.deepEqual(await last, { path: linkedFolder }, 'waiting requests run in order');
  await waitTree(linkedFolder, 'Linked draft');
  assert.equal(inActive('branch', '--show-current').toString().trim(), 'main');
  inActive('branch', '-D', 'from-command');
  const nested = join(activeFolder, 'nested');
  inActive('worktree', 'add', nested, '-b', 'nested');
  assert.deepEqual(await openFromCommand(activeFolder, 'nested'), { path: nested }, 'a worktree inside a trusted repository opens without asking');
  await waitTree(nested, '');
  assert.deepEqual(await openFromCommand(linkedFolder), { path: linkedFolder });
  await waitTree(linkedFolder, 'Linked draft');
  inActive('worktree', 'remove', nested);
  inActive('branch', '-D', 'nested');

  // The Branch tab combines every commit, and the command can open it at a line.
  const lines = edits => Array.from({ length: 700 }, (_, index) => (edits[index + 1] ?? 'line ' + (index + 1)) + '\n').join('');
  const saveLines = (message, edits, other) => {
    writeFileSync(join(activeFolder, 'long.txt'), lines(edits));
    if (other) writeFileSync(join(activeFolder, 'other.txt'), lines({}));
    inActive('add', 'long.txt', 'other.txt');
    inActive('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', message);
  };
  saveLines('Add long files', {}, true);
  inActive('switch', '-c', 'review');
  saveLines('First edit', { 20: 'edited first' });
  saveLines('Second edit', { 20: 'edited first', 600: 'edited second' });
  inActive('switch', 'main');
  const lineShown = (path, line, text) => watch(`(() => {
    const rows = [...document.querySelectorAll('.history-file[data-path="${path}"] tr[data-target]')];
    const box = rows[0]?.getBoundingClientRect(), pane = document.querySelector('.history-diffs')?.getBoundingClientRect();
    return rows.length && rows.at(-1).querySelector('.line-number:nth-last-child(3)').textContent === '${line}'
      && rows.at(-1).textContent.includes(${JSON.stringify(text)}) && box.top >= pane.top && box.bottom <= pane.bottom
      && document.querySelector('.view-tabs [aria-pressed=true]').textContent.includes('Branch');
  })()`, path + ':' + line);
  const at = (file, line, base) => openFromCommand(activeFolder, 'review', { file, line, base });
  assert.deepEqual(await at('long.txt', 20), { path: activeFolder });
  await lineShown('long.txt', 20, 'edited first');
  assert.equal(await run("document.querySelector('.branch-header .description-toggle').textContent"), '2 commits');
  assert.deepEqual(await run("[...document.querySelectorAll('.sidebar .file-row strong')].map(item => item.textContent)"), ['long.txt']);
  assert.match(await run("document.querySelector('.sidebar .file-row[aria-current=true]').textContent"), /long\.txt/);
  const fullSize = window.getContentSize();
  window.setContentSize(850, 570);
  await watch('innerWidth === 850', 'smallest window');
  assert.ok(await run("[...document.querySelectorAll('.view-tabs, .view-tabs button')].every(item => item.scrollWidth <= item.clientWidth)"), 'the view tabs fit the smallest window');
  if (process.env.WARDEN_NARROW) writeFileSync(process.env.WARDEN_NARROW, (await window.webContents.capturePage()).toPNG());
  window.setContentSize(...fullSize);
  const sidebarWidth = () => run("Math.round(document.querySelector('.sidebar').getBoundingClientRect().width)");
  const waitWidth = (width, label) => until(async () => await sidebarWidth() === width, label);
  const defaultWidth = await sidebarWidth();
  const dragSidebar = async distance => {
    const { x, y } = await run("(() => { const box = document.querySelector('.sidebar-resizer').getBoundingClientRect(); return { x: Math.round(box.x + 4), y: Math.round(box.y + box.height / 2) }; })()");
    window.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    window.webContents.sendInputEvent({ type: 'mouseMove', x: x + distance, y, modifiers: ['leftButtonDown'] });
    window.webContents.sendInputEvent({ type: 'mouseUp', x: x + distance, y, button: 'left', clickCount: 1 });
  };
  await dragSidebar(100);
  await waitWidth(defaultWidth + 100, 'dragged sidebar width');
  await watch(`localStorage.getItem('sidebar-width') === '${defaultWidth + 100}'`, 'saved sidebar width');
  await run("document.querySelector('.brand').click()");
  await watch("!document.querySelector('.sidebar')", 'repository home');
  await selectTab(activeName);
  await watch("!!document.querySelector('.history-diffs')", 'review after returning');
  assert.equal(await sidebarWidth(), defaultWidth + 100, 'the sidebar keeps its width');
  window.setContentSize(850, 570);
  await waitWidth(370, 'the review pane keeps its space in a small window');
  window.setContentSize(...fullSize);
  await waitWidth(defaultWidth + 100, 'the chosen width returns with the space');
  await dragSidebar(-1000);
  await waitWidth(235, 'narrowest sidebar');
  await run("document.querySelector('.sidebar-resizer').focus()");
  pressKey('Right');
  await waitWidth(251, 'sidebar resized from the keyboard');
  await run("document.querySelector('.sidebar-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
  await waitWidth(defaultWidth, 'default sidebar width');
  assert.equal(await run("localStorage.getItem('sidebar-width')"), null);
  await watch("/edited first.*edited second/.test(document.querySelector('.history-diffs')?.textContent)", 'both edits after resizing');
  for (const mode of ['unified', 'wipe', 'split']) {
    await textMode(mode);
    await at('long.txt', 600);
    await lineShown('long.txt', 600, 'edited second');
    await at(join(activeFolder, 'long.txt'), 300);
    await lineShown('long.txt', 300, 'line 300');
  }
  await at('other.txt', 650);
  await lineShown('other.txt', 650, 'line 650');
  assert.match(await run("document.querySelector('.sidebar .file-list').textContent"), /other\.txt=/);
  assert.match((await at('long.txt', 701)).error, /700 lines/);
  await watch("document.querySelector('.error-bar')?.textContent.includes('700 lines')", 'line error in the window');
  await run("document.querySelector('[aria-label=\"Dismiss error\"]').click()");
  // Links open the same places, but only in trusted repositories and without switching branches unasked.
  const followLink = request => app.emit('open-url', { preventDefault() {} }, require('../dist/command.cjs').requestLink(request));
  followLink({ path: activeFolder, branch: 'review', file: 'long.txt', line: 20 });
  await lineShown('long.txt', 20, 'edited first');
  followLink({ path: root });
  await watch("document.querySelector('.error-bar')?.textContent.includes('not in a repository you have trusted')", 'untrusted link refused');
  await run("document.querySelector('[aria-label=\"Dismiss error\"]').click()");
  followLink({ path: activeFolder, branch: 'main' });
  await waitForConfirmation('Switch branches?');
  pressKey('Escape');
  await watch("document.querySelector('.error-bar')?.textContent.includes('was not switched')", 'branch switch declined');
  assert.equal(inActive('branch', '--show-current').toString().trim(), 'review');
  await run("document.querySelector('[aria-label=\"Dismiss error\"]').click()");
  assert.match((await at('nowhere.txt', 1)).error, /not on this branch/);
  assert.match((await at('long.txt', 1, 'nowhere')).error, /branch named nowhere/);
  await at(undefined, undefined, 'feature/test');
  await watch("document.querySelector('.branch-base select')?.value === 'refs/heads/feature/test' && document.querySelector('.branch-header .description-toggle')?.textContent === '4 commits' && document.querySelectorAll('.sidebar .file-row').length === 3", 'chosen base');
  await watch("!document.querySelector('tr[data-target]')", 'line mark cleared');
  await run("document.querySelector('.branch-header .file-actions button').click()");
  await watch("document.querySelector('.blast-scope')?.textContent === 'Review compared with feature/test (4 commits)'", 'Blast radius uses the same base');
  await run("[...document.querySelectorAll('.sidebar .file-row')].find(row => row.textContent.includes('other.txt')).click()");
  await watch("document.querySelector('.sidebar .file-row[aria-current=true]')?.textContent.includes('other.txt') && !document.querySelector('#review-blast')", 'file chosen in the Branch tab');
  await run(`(() => {
    const base = document.querySelector('.branch-base select');
    base.value = '';
    base.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await watch("document.querySelector('.branch-header .description-toggle')?.textContent === '2 commits'", 'automatic base');
  // Branch and History reviews also come back in the next frame, at the same place.
  const returnsAtOnce = async label => {
    const shown = `(() => {
      const pane = document.querySelector('.history-diffs'), box = pane.getBoundingClientRect();
      return { top: Math.round(pane.scrollTop), rows: document.querySelectorAll('.commit-row').length,
        files: [...pane.querySelectorAll('.history-file')].filter(file => {
          const { top, bottom } = file.getBoundingClientRect();
          return bottom > box.top && top < box.bottom;
        }).map(file => file.dataset.path + (file.querySelector('.text-diff, table') ? '' : ' loading')) };
    })()`;
    await watch(`(() => { const { files } = ${shown}; return files.length && !files.some(file => file.endsWith('loading')); })()`, label + ' drawn');
    await settleScroll();
    const before = await run(shown);
    await selectTab(missingName);
    await watch("document.querySelector('.view-tabs button')?.getAttribute('aria-pressed') === 'true'", 'other tab');
    assert.deepEqual((await nextFrame(activeName)).loading, [], label + ' returns without loading');
    assert.deepEqual(await run(shown), before, label + ' keeps its place');
    return before;
  };
  assert.deepEqual((await returnsAtOnce('Branch')).files, ['long.txt']);
  await run("document.querySelector('.branch-header .description-toggle').click()");
  await watch("document.querySelectorAll('.commit-row').length >= 3", 'commits in History');
  await run("[...document.querySelectorAll('.commit-row')].find(row => row.textContent.includes('Add long files')).click()");
  await watch("document.querySelectorAll('.history-file').length && document.querySelector('.history-header h2').textContent === 'Add long files'", 'commit with two files');
  await run("(() => { const files = document.querySelector('.history-files'); files.value = files.options[1].value; files.dispatchEvent(new Event('change', { bubbles: true })); })()");
  await watch("document.querySelector('.history-file[data-path=\"other.txt\"] table') && document.querySelector('.history-diffs').scrollTop > 0", 'second file');
  await run("document.querySelector('.history-diffs').scrollTop -= 200");
  assert.deepEqual((await returnsAtOnce('History')).files, ['long.txt', 'other.txt']);
  await run("[...document.querySelectorAll('.view-tabs button')].find(button => button.textContent.includes('Branch')).click()");
  await openFromCommand(activeFolder, 'main');
  await watch("document.querySelector('.review-panel .empty')?.textContent.includes('main is the main branch')", 'main has no branch changes');
  inActive('branch', '-D', 'review');
  await run("document.querySelector('.view-tabs button').click()");
  await run("[...document.querySelectorAll('.file-row')].find(row => row.textContent.includes('edit.txt')).click()");
  await openFromCommand(linkedFolder);
  await waitTree(linkedFolder, 'Linked draft');
  console.log('Branch review checks passed.');
  assert.deepEqual(await run(tabNames), [missingName, repoName, activeName]);
  console.log('Command requests passed.');
  inActive('config', 'user.name', 'Test');
  inActive('config', 'user.email', 'test@example.org');
  const conflictPath = join(activeFolder, 'collision.txt');
  const commitCollision = value => {
    writeFileSync(conflictPath, value + '\n');
    inActive('add', 'collision.txt');
    inActive('commit', '-m', value);
  };
  commitCollision('base');
  inActive('switch', '-c', 'topic');
  commitCollision('topic');
  inActive('switch', 'main');
  commitCollision('main');
  assert.throws(() => inActive('merge', 'topic'));
  await chooseTree(activeFolder, '2 changes');
  await waitTree(activeFolder, 'Main draft');
  await watch("document.querySelector('.file-row[aria-current=true]')?.textContent.includes('edit.txt')", 'prior file remains selected');
  await run("[...document.querySelectorAll('.file-row')].find(row => row.textContent.includes('collision.txt')).click()");
  await watch("!!document.querySelector('#working-result')", 'conflict editor');
  await run(`(() => {
    const input = document.querySelector('#working-result');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'unfinished resolution');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await chooseTree(linkedFolder, '1 change');
  await waitTree(linkedFolder, 'Linked draft');
  await chooseTree(activeFolder, '2 changes');
  await waitTree(activeFolder, 'Main draft');
  await watch("document.querySelector('#working-result')?.value === 'unfinished resolution'", 'conflict draft restored');
  assert.deepEqual((await run('window.switchFrames')).loading, [], 'returning to a conflict does not flash a loading message');
  await chooseTree(linkedFolder, '1 change');
  await waitTree(linkedFolder, 'Linked draft');
  writeFileSync(conflictPath, 'external edit');
  await chooseTree(activeFolder, '2 changes');
  await waitTree(activeFolder, 'Main draft');
  await watch("document.querySelector('.conflict-result[role=alert] textarea')?.value === 'unfinished resolution'", 'conflict recovery');
  assert.equal(await run("document.querySelector('#working-result').value"), 'external edit');
  assert.ok(inActive('ls-files', '--unmerged').length);

  // Use the test runner's Node executable so agent detection can find it on every platform.
  const agentScript = join(root, 'agent.cjs');
  writeFileSync(agentScript, `
    const { readFileSync, writeFileSync } = require('node:fs');
    const prompt = readFileSync(0, 'utf8');
    writeFileSync(${JSON.stringify(join(root, 'agent-prompt.txt'))}, prompt);
    const revise = /^In (.+), change/.exec(prompt);
    if (prompt.includes('Explain what each side changed')) console.log('Both sides rewrote collision.txt.');
    else if (prompt.startsWith('Summarize what this branch')) console.log('Visitors get a new guide.');
    else if (prompt.startsWith('Decide which of these Git branches')) console.log('[{"branch": "stray", "reason": "Reworded on main"}]');
    else if (prompt.startsWith('Explain what this change')) console.log('It repeats the linked edit.');
    else if (revise) { writeFileSync(revise[1], 'revised by agent\\n'); console.log('Shortened ' + revise[1]); }
    else if (prompt.startsWith('Group these staged files')) console.log(JSON.stringify([
      { message: 'Add guide', files: [1] }, { message: 'Add tests', files: [2] }
    ]));
    else if (prompt.startsWith('Write a commit message')) console.log('Add the linked edit\\n\\nWritten by the stand-in agent.');
    else {
      const files = [...prompt.matchAll(/^- (.+)$/gm)].map(match => match[1]);
      for (const file of files) writeFileSync(file, 'resolved by agent\\n');
      console.log('Resolved ' + files.join(', '));
    }
  `);
  const agentCommand = `"${process.env.WARDEN_SMOKE_NODE}" "${agentScript}"`;
  writeFileSync(join(profile, 'agent-actions.json'), JSON.stringify({
    agents: { standIn: { name: 'Stand-in agent', edit: agentCommand, read: agentCommand } },
    actions: require('../dist/agent.cjs').defaultCatalog.actions,
  }, null, 2));
  await run("document.querySelector('.agent-menu summary').click()");
  await watch("document.querySelector('.agent-menu .popover')?.textContent.includes('Runs Stand-in agent')", 'agent menu reloaded');
  const agentItem = name => `[...document.querySelectorAll('.agent-menu .popover button')].find(button => button.textContent.startsWith(${JSON.stringify(name)}))`;
  assert.equal(await run(`${agentItem('Update from main')}.disabled`), true, 'Update from main waits for a clean tree');
  assert.match(await run(`${agentItem('Update from main')}.textContent`), /Commit or stash your changes first/);
  assert.equal(await run(`${agentItem('Draft commit message')}.disabled`), true, 'nothing staged');
  await run("document.querySelector('.agent-menu summary').click()");
  await run("document.querySelector('.settings-button').click()");
  await watch("document.querySelector('dialog[open] .agent-setting')?.textContent === 'Found Stand-in agent, so actions run it.'", 'detected agent in Settings');
  assert.equal(await run("document.querySelector('dialog[open] select:has(option[value=standIn])').selectedOptions[0].textContent"), 'Automatic · Stand-in agent');
  await run("document.querySelector('dialog[open] [aria-label=\"Close dialog\"]').click()");
  const explainConflict = "[...document.querySelectorAll('.conflict-pane .file-actions .agent-button')].find(button => button.textContent.includes('Explain conflict'))";
  await watch(`!!${explainConflict} && !${explainConflict}.disabled`, 'Explain conflict in the conflict view');
  await run(`${explainConflict}.click()`);
  await watch("document.querySelector('.agent-bar[data-status=done] .agent-answer')?.textContent === 'Both sides rewrote collision.txt.'", 'conflict explained');
  // The test replaced the conflict markers earlier, so the agent receives all three versions instead.
  assert.match(readFileSync(join(root, 'agent-prompt.txt'), 'utf8'),
    /^Git stopped a merge with a conflict in collision\.txt\.[\s\S]*\nCommon base:\nbase\n\n\nCurrent branch:\nmain\n\n\nIncoming change:\ntopic\n$/);
  await run("document.querySelector('[aria-label=\"Dismiss agent result\"]').click()");
  await watch("!document.querySelector('.agent-bar')", 'conflict explanation dismissed');
  const resolveButton = "[...document.querySelectorAll('.operation-bar .agent-button')].find(button => button.textContent.includes('Resolve conflicts'))";
  await watch(`${resolveButton} && !${resolveButton}.disabled`, 'Resolve conflicts in the operation bar');
  await run(`${resolveButton}.click()`);
  await watch("document.querySelector('.agent-bar[data-status=done]')?.textContent.includes('The agent resolved 1 file')",
    'agent resolved the conflict');
  assert.equal(readFileSync(conflictPath, 'utf8'), 'resolved by agent\n');
  assert.ok(inActive('ls-files', '--unmerged').length, 'the user stages the agent result');
  await run("document.querySelector('.agent-log summary').click()");
  assert.match(await run("document.querySelector('.agent-log pre').textContent"), /Stand-in agent · editing\nResolved collision\.txt/);
  await run("document.querySelector('[aria-label=\"Dismiss agent result\"]').click()");
  await watch("!document.querySelector('.agent-bar')", 'agent result dismissed');
  await chooseTree(linkedFolder, '1 change');
  await waitTree(linkedFolder, 'Linked draft');

  // Hunk actions and a commit with an agent-written message, in the linked worktree.
  const agentPrompt = () => readFileSync(join(root, 'agent-prompt.txt'), 'utf8');
  const agentDone = text => watch(`document.querySelector('.agent-bar[data-status=done]')?.textContent.includes(${JSON.stringify(text)})`, text);
  const dismissAgent = async () => {
    await run("document.querySelector('[aria-label=\"Dismiss agent result\"]').click()");
    await watch("!document.querySelector('.agent-bar')", 'agent result dismissed');
  };
  await run("[...document.querySelectorAll('.file-row')].find(row => row.textContent.includes('edit.txt')).click()");
  const hunkButton = name => `[...document.querySelectorAll('.hunk-actions .agent-button')].find(button => button.textContent.includes(${JSON.stringify(name)}))`;
  await watch(`!!(${hunkButton('Explain hunk')} && ${hunkButton('Revise hunk')})`, 'hunk agent actions');
  await run(`${hunkButton('Explain hunk')}.click()`);
  await agentDone('The agent replied.');
  assert.equal(await run("document.querySelector('.agent-answer').textContent"), 'It repeats the linked edit.');
  assert.match(agentPrompt(), /^Explain what this change to edit\.txt does[\s\S]*\n@@ -0,0 \+1,180 @@\n\+linked edit\n/);
  await dismissAgent();
  await run(`${hunkButton('Revise hunk')}.click()`);
  await watch("document.querySelector('dialog[open]')?.getAttribute('aria-label') === 'Revise hunk'", 'revise question');
  await run(`(() => {
    const input = document.querySelector('dialog[open] input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Say it once');
    document.querySelector('dialog[open] .primary').click();
  })()`);
  await agentDone('Done.');
  assert.equal(readFileSync(join(linkedFolder, 'edit.txt'), 'utf8'), 'revised by agent\n');
  assert.match(agentPrompt(), /^In edit\.txt, change the code shown in this hunk \(around lines 1–180 of the current file\) as follows:\nSay it once\n/);
  await dismissAgent();
  // Nothing is staged, so Commit stages the untracked file before the agent writes the message.
  await setDraft('');
  const commitButton = "document.querySelector('.commit-form button.primary')";
  await watch(`${commitButton}.textContent.trim() === 'Commit 1 file with agent message' && !${commitButton}.disabled`, 'agent commit available');
  assert.ok(await run(`(() => {
    const form = document.querySelector('.commit-form');
    const sidebar = form.closest('.sidebar');
    const previousWidth = sidebar.style.width;
    sidebar.style.width = '235px';
    try {
      return form.scrollWidth <= form.clientWidth;
    } finally {
      sidebar.style.width = previousWidth;
    }
  })()`), 'commit fields and agent actions fit the narrowest sidebar');
  await run(`${commitButton}.click()`);
  await agentDone('Committed “Add the linked edit”.');
  assert.equal(git(['-C', linkedFolder, 'log', '-1', '--format=%B']).trim(), 'Add the linked edit\n\nWritten by the stand-in agent.');
  await watch("document.querySelector('#commit-summary').value === ''", 'commit form cleared');
  assert.equal(git(['-C', linkedFolder, 'status', '--porcelain']), '', 'every change was committed');
  await dismissAgent();
  // In History, hunks offer only the actions that leave files alone.
  await run("document.querySelector('.view-tabs button:last-child').click()");
  await watch("document.querySelector('.commit-row')?.textContent.includes('Add the linked edit')", 'agent commit in history');
  await run("document.querySelector('.commit-row').click()");
  await watch(`!!${hunkButton('Explain hunk')}`, 'Explain hunk in history');
  assert.equal(await run(`!!${hunkButton('Revise hunk')}`), false, 'no Revise hunk in history');
  await run(`${hunkButton('Explain hunk')}.click()`);
  await agentDone('The agent replied.');
  assert.match(agentPrompt(), /^Explain what this change to edit\.txt does[\s\S]*\n@@ -0,0 \+1 @@\n\+revised by agent/);
  await dismissAgent();
  await run("document.querySelector('.view-tabs button:first-child').click()");
  await watch("!!document.querySelector('#commit-summary')", 'back to Changes');
  writeFileSync(join(linkedFolder, 'guide-group.txt'), 'guide');
  writeFileSync(join(linkedFolder, 'test-group.txt'), 'tests');
  await run("document.querySelector('[aria-label=\"Refresh repository\"]').click()");
  await watch(`${commitButton}.textContent.includes('Commit all 2 files') && !${commitButton}.disabled`, 'grouped agent commit');
  await run(`${commitButton}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))`);
  await agentDone('Created 2 commits.');
  assert.equal(git(['-C', linkedFolder, 'log', '-2', '--format=%s']).trim(), 'Add tests\nAdd guide');
  await dismissAgent();
  // The Branch tab and the Agent menu both summarize against the base chosen in the tab.
  git(['-C', linkedFolder, 'branch', 'summary-base', 'HEAD^']);
  await run("document.querySelector('[aria-label=\"Refresh repository\"]').click()");
  await run("[...document.querySelectorAll('.view-tabs button')].find(button => button.textContent.includes('Branch')).click()");
  await watch("!!document.querySelector('.branch-base option[value=\"refs/heads/summary-base\"]')", 'summary base listed');
  await setControl('.branch-base select', 'refs/heads/summary-base');
  await watch("document.querySelector('.branch-header .description-toggle')?.textContent === '1 commit'", 'summary base chosen');
  const summarizeButtons = ["document.querySelector('.branch-header .agent-button')", agentItem('Summarize branch')];
  for (const button of summarizeButtons) {
    writeFileSync(join(root, 'agent-prompt.txt'), '');
    await watch(`!!${button} && !${button}.disabled`, 'Summarize branch available');
    await run(`${button}.click()`);
    await agentDone('The agent replied.');
    assert.equal(await run("document.querySelector('.agent-answer').textContent"), 'Visitors get a new guide.');
    assert.match(agentPrompt(), /compared with summary-base,[\s\S]*oldest first:\n- Add tests\n\nAll changes/);
    await dismissAgent();
  }
  await setControl('.branch-base select', '');
  await run("document.querySelector('.view-tabs button:first-child').click()");
  await watch("!!document.querySelector('#commit-summary')", 'back to Changes after the summary');
  git(['-C', linkedFolder, 'branch', '-D', 'summary-base']);
  // Clean up merged branches deletes only what stays checked, along with its worktree and saved draft.
  const inLinked = (...args) => git(['-C', linkedFolder, ...args]).trim();
  const tidyFolder = join(linkedFolder, 'tidy tree');
  git(['init', '-q', '--bare', '-b', 'main', join(root, 'cleanup.git')]);
  inLinked('remote', 'add', 'origin', join(root, 'cleanup.git'));
  writeFileSync(join(inLinked('rev-parse', '--path-format=absolute', '--git-common-dir'), 'info', 'exclude'), 'tidy tree\n', { flag: 'a' });
  inLinked('worktree', 'add', '-q', '-b', 'tidy', tidyFolder);
  git(['-C', tidyFolder, 'commit', '-q', '--allow-empty', '-m', 'Tidy']);
  inLinked('push', 'origin', 'tidy:refs/heads/main');
  inLinked('update-ref', 'refs/heads/stray', inLinked('commit-tree', 'HEAD~2^{tree}', '-p', 'HEAD', '-m', 'Stray work'));
  await run("document.querySelector('[aria-label=\"Refresh repository\"]').click()");
  await watch(`!!${agentItem('Clean up merged branches')} && !${agentItem('Clean up merged branches')}.disabled`, 'cleanup available');
  await run(`${agentItem('Clean up merged branches')}.click()`);
  await waitForConfirmation('Delete merged branches?');
  const choice = name => `[...document.querySelectorAll('.confirmation-choices .check')].find(item => item.querySelector('strong').textContent === ${JSON.stringify(name)})`;
  assert.deepEqual(await run(`[${choice('tidy')}, ${choice('stray')}].map(item => item.querySelector('input').checked)`), [true, false]);
  assert.ok((await run(`${choice('tidy')}.textContent`)).includes('Also deletes its worktree: ' + tidyFolder));
  await acceptConfirmation();
  await watch("document.querySelector('.agent-bar[data-status=done] .agent-answer')?.textContent.includes('- tidy (was ')", 'merged branch deleted');
  assert.ok(!existsSync(tidyFolder) && !inLinked('branch', '--list', 'tidy') && inLinked('branch', '--list', 'stray'));
  await dismissAgent();
  await setDraft('Linked draft');
  await run("document.querySelector('.settings-button').click()");
  await run("[...document.querySelectorAll('dialog[open] button')].find(button => button.textContent === 'Reset agent actions').click()");
  await waitForConfirmation('Reset agent actions?');
  await acceptConfirmation();
  await until(() => JSON.parse(readFileSync(join(profile, 'agent-actions.json'), 'utf8')).agents.claude, 'actions reset');
  assert.deepEqual(JSON.parse(readFileSync(join(profile, 'agent-actions.json'), 'utf8')), require('../dist/agent.cjs').defaultCatalog);
  await watch("[...document.querySelectorAll('dialog[open] select option')].some(option => option.value === 'codex')", 'Settings lists the built-in agents');
  await run("document.querySelector('dialog[open] [aria-label=\"Close dialog\"]').click()");
  console.log('Agent action checks passed.');
  console.log('Worktree trust, counts, switching, scroll, conflict recovery and draft checks passed.');

  if (process.env.WARDEN_SMOKE_SCREENSHOT) {
    const image = await window.webContents.capturePage();
    writeFileSync(process.env.WARDEN_SMOKE_SCREENSHOT, image.toPNG());
  }
  console.log('Electron smoke passed: image and audio comparisons, text hunk, batch file actions, history, and Git askpass cancellation.');
  if (process.platform === 'win32') {
    window.setSize(1000, 700);
    if (!hidden) {
      window.maximize();
      await until(() => window.isMaximized(), 'maximize before restart');
      window.focus();
      window.webContents.focus();
    }
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Q', modifiers: ['control'] });
    await until(() => window.isDestroyed(), 'Ctrl+Q');
  }
}

void main().then(() => {
  app.quit();
}, error => {
  console.error(error);
  const window = BrowserWindow.getAllWindows()[0];
  if (window && !window.isDestroyed()) {
    void window.webContents.executeJavaScript('document.body.innerText').then(text => {
      console.error(text.slice(0, 2500));
      app.exit(1);
    }, () => app.exit(1));
  } else app.exit(1);
});
