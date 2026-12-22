const { spawnSync } = require('node:child_process');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const electron = require('electron');

// Match fs.promises.realpath in the app, including Windows short names and macOS symlinks.
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'warden-desktop-')));
try {
  const screenshots = process.argv[2] === '--screenshots';
  const args = [...process.argv.slice(screenshots ? 3 : 2), join(__dirname, 'smoke.cjs')];
  const options = {
    env: {
      ...process.env,
      WARDEN_SMOKE_ROOT: root,
      WARDEN_SMOKE_NODE: process.execPath,
      WARDEN_SCREENSHOTS: screenshots ? '1' : '0',
      WARDEN_SMOKE_RESTART: '0',
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ASKPASS: '',
    },
    stdio: 'inherit',
  };
  for (const restart of screenshots ? ['0'] : ['0', '1']) {
    options.env.WARDEN_SMOKE_RESTART = restart;
    const result = spawnSync(electron, args, options);
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    if (process.exitCode) break;
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
