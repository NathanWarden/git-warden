const { app, BrowserWindow, dialog } = require('electron');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');

const root = process.env.WARDEN_MEMORY_ROOT;
if (!root) throw Error('Run npm run benchmark:memory');
const profile = join(root, 'profile');
mkdirSync(profile);
app.setPath('userData', profile);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [join(root, 'fixture')] });
require('node:v8').setFlagsFromString('--expose_gc');
const collect = require('node:vm').runInNewContext('gc');
require('../dist/main.cjs');

const marker = join(root, 'stage');
const samples = [];
const rows = [];
const mib = bytes => Math.round(bytes / 104857.6) / 10;
const metrics = ['privateBytes', 'dedicated', 'shared'];

function sampler() {
  if (process.platform !== 'win32') return;
  const child = spawn('pwsh.exe', ['-NoProfile', '-File', join(__dirname, 'memory-windows.ps1')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  child.on('error', error => console.warn('GPU sampler unavailable:', error.message));
  createInterface({ input: child.stdout }).on('line', line => {
    const [time, stage, privateBytes, dedicated, shared] = line.split(',');
    if (Number.isFinite(Number(shared))) {
      samples.push({ time: +time, stage, privateBytes: +privateBytes, dedicated: +dedicated, shared: +shared });
    }
  });
  return child;
}

function summary(group, peak = false) {
  if (!group.length) return {};
  return Object.fromEntries(metrics.map(key => {
    const sorted = group.map(sample => sample[key]).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return [key, mib(peak ? sorted.at(-1) : (sorted[mid] + sorted[sorted.length - mid - 1]) / 2)];
  }));
}

async function measure() {
  await app.whenReady();
  while (!BrowserWindow.getAllWindows().length) await delay(100);
  const window = BrowserWindow.getAllWindows()[0];
  window.setContentSize(1280, 800);
  const web = window.webContents;
  web.setBackgroundThrottling(false);
  const js = code => web.executeJavaScript(code);
  async function until(code) {
    for (let i = 0; i < 200; i++) {
      if (await js(code)) return;
      await delay(100);
    }
    throw Error('Timeout waiting for ' + code);
  }
  await until("!!document.querySelector('.welcome-actions button')");
  web.debugger.attach('1.3');
  const cdp = method => web.debugger.sendCommand(method);
  const child = sampler();
  const stage = label => writeFileSync(marker, label + ':' + app.getAppMetrics().map(m => m.pid).join(','));
  async function snapshot(label) {
    await delay(850);
    const raw = await cdp('Runtime.getHeapUsage');
    await cdp('HeapProfiler.collectGarbage');
    collect();
    await delay(250);
    const heap = await cdp('Runtime.getHeapUsage');
    const dom = await cdp('Memory.getDOMCounters');
    const main = process.memoryUsage().heapUsed;
    const canvasPixels = await js('[...document.querySelectorAll("canvas")].reduce((n,c) => n + c.width * c.height, 0)');
    const settled = label + '-settled';
    stage(settled);
    await delay(920);
    rows.push({ label, renderer: mib(heap.usedSize), main: mib(main), rawRenderer: mib(raw.usedSize),
      nodes: dom.nodes, canvasPixels, ...summary(samples.filter(sample => sample.stage === settled)) });
    console.log(label, rows.at(-1).renderer, 'MiB renderer heap');
  }
  const select = name => js("[...document.querySelectorAll('.file-row')].find(b=>b.title===" + JSON.stringify(name) + ").click()");
  const small = () => until("document.querySelector('.text-diff')?.textContent.includes('new')");
  try {
    stage('startup');
    await delay(3000);
    const gpu = await app.getGPUInfo('complete');
    const compositing = app.getGPUFeatureStatus().gpu_compositing;
    if (compositing !== 'enabled') console.warn('Hardware compositing unavailable:', compositing);
    // The first Windows counter enumeration can take several seconds on a cold start.
    if (child?.pid) {
      for (let attempt = 0; attempt < 80 && !samples.length && child.exitCode === null; attempt++) await delay(100);
    }
    stage('home');
    await snapshot('home');
    stage('list');
    await js("document.querySelector('.welcome-actions button').click()");
    await until("document.querySelector('dialog[open]')?.getAttribute('aria-label')==='Trust this repository?'");
    await js("document.querySelector('dialog[open] button.primary').click()");
    await small();
    await delay(900);
    await snapshot('list');
    for (let i = 1; i <= Number(process.env.WARDEN_CYCLES); i++) {
      stage('image' + i);
      await select('b-image.png');
      await until("document.querySelectorAll('.image-panels canvas').length===3 && document.querySelector('.image-tools')?.textContent.includes('changed pixels')");
      await snapshot('image' + i);
      stage('modes' + i);
      for (const mode of ['exact', 'inversion', 'magnitude', 'wipe']) {
        await js("(()=>{const s=document.querySelector('.image-controls select');s.value='" + mode +
          "';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
        await delay(250);
        await until("document.querySelector('.image-panels canvas[aria-label=\"Diff image\"]')?.style.visibility === ''");
      }
      await snapshot('modes' + i);
      stage('small' + i);
      await select('a-small.txt');
      await small();
      await snapshot('small' + i);
    }
    stage('large');
    await select('c-large.txt');
    await until("document.querySelector('.wipe-after')?.textContent.includes('row 0 example')");
    await snapshot('large');
    stage('scroll');
    await js("document.querySelector('.text-diff').scrollTop=999999");
    await until("document.querySelector('.wipe-after')?.textContent.includes('row 14999 example')");
    await snapshot('scroll');
    stage('return');
    await select('a-small.txt');
    await small();
    await snapshot('return');
    stage('closed');
    await js("document.querySelector('.close-tab').click()");
    await until("!!document.querySelector('.welcome-actions button')");
    const closed = Date.now();
    await snapshot('closed');
    const idle = Number(process.env.WARDEN_IDLE);
    for (const seconds of new Set([5, idle])) {
      stage('waiting');
      await delay(Math.max(0, closed + seconds * 1000 - Date.now() - 1100));
      await snapshot('idle' + seconds);
    }
    const peak = summary(samples.filter(sample => sample.stage !== 'startup'), true);
    if (!samples.length) console.warn('No Windows process counters. Reporting heap and DOM measurements only.');
    console.log('Memory in MiB, OS counters sampled separately from heap');
    console.table(rows);
    console.log('Sampled peaks (MiB)', peak);
    writeFileSync(join(root, 'result.json'), JSON.stringify({ platform: process.platform,
      electron: process.versions.electron, compositing, renderer: gpu.auxAttributes?.glRenderer,
      deviceScale: await js('devicePixelRatio'), rowsMiB: rows, peakMiB: peak, samplesBytes: samples }));
  } finally {
    writeFileSync(marker, 'end');
    child?.kill();
    web.debugger.detach();
  }
}

measure().then(() => app.quit(), error => { console.error(error); app.exit(1); });
