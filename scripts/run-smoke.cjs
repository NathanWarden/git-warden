const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const electron = require('electron');

const root = mkdtempSync(join(tmpdir(), 'warden-desktop-'));
try {
  const result = spawnSync(electron, [...process.argv.slice(2), join(__dirname, 'smoke.cjs')], {
    env: {
      ...process.env,
      WARDEN_SMOKE_ROOT: root,
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ASKPASS: '',
    },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
