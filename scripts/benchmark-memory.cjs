const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { crc32, deflateSync } = require('node:zlib');
const electron = require('electron');

function option(name, fallback, min, max) {
  const arg = process.argv.slice(2).find(value => value.startsWith('--' + name + '='));
  const n = arg ? Number(arg.split('=')[1]) : fallback;
  if (!Number.isInteger(n) || n < min || n > max) throw Error('Invalid --' + name);
  return n;
}
const runs = option('runs', 1, 1, 20);
const cycles = option('cycles', 2, 1, 100);
const idle = option('idle', 30, 5, 300);

// Generate a deterministic RGB image without allocating its pixels in Electron.
function png(variant) {
  const size = 3072;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(name, data) {
    const buffer = Buffer.alloc(data.length + 12);
    buffer.writeUInt32BE(data.length);
    buffer.write(name, 4);
    data.copy(buffer, 8);
    buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4);
    return buffer;
  }
  const raw = Buffer.alloc(size * (1 + 3 * size));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const offset = y * (1 + 3 * size) + 1 + x * 3;
      raw[offset] = x >> 4;
      raw[offset + 1] = y >> 4;
      raw[offset + 2] = (x ^ y ^ variant) >> 4;
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function fixture(root, env) {
  const repo = join(root, 'fixture');
  mkdirSync(join(repo, 'files'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
  const write = (name, data) => writeFileSync(join(repo, name), data);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Profiler');
  git('config', 'user.email', 'profile@example.test');
  git('config', 'core.autocrlf', 'false');
  write('a-small.txt', 'old\n');
  write('b-image.png', png(0));
  git('add', '.');
  git('commit', '-m', 'Base');
  write('a-small.txt', 'new\n');
  write('b-image.png', png(128));
  write('c-large.txt', Array.from({ length: 15000 }, (_, i) =>
    'row ' + i + ' example source text for heap measurements\n').join(''));
  for (let i = 0; i < 1000; i++) write('files/item-' + i + '.txt', 'example ' + i + '\n');
}

const output = join(__dirname, '..', 'out', 'memory');
mkdirSync(output, { recursive: true });
const report = join(output, Date.now() + '.json');
const results = [];
for (let i = 0; i < runs; i++) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'warden-memory-')));
  try {
    const env = { ...process.env, WARDEN_MEMORY_ROOT: root, WARDEN_CYCLES: String(cycles),
      WARDEN_IDLE: String(idle), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty.cfg') };
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG_COUNT', 'GIT_TEMPLATE_DIR']) delete env[key];
    fixture(root, env);
    console.log('Memory run %d of %d', i + 1, runs);
    execFileSync(electron, [join(__dirname, 'memory-session.cjs')], {
      env, stdio: 'inherit', timeout: (120 + cycles * 35 + idle) * 1000,
    });
    results.push(JSON.parse(readFileSync(join(root, 'result.json'), 'utf8')));
    writeFileSync(report, JSON.stringify({ cycles, idle, results }, null, 2));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}
console.log('Memory report:', report);
