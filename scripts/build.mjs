import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await Promise.all([
  build({
    entryPoints: {
      main: 'src/main/index.ts',
      preload: 'src/main/preload.ts',
      cli: 'src/main/cli.ts',
      command: 'src/main/command.ts',
      git: 'src/main/git.ts',
      agent: 'src/main/agent.ts',
      branch: 'src/main/branch.ts',
      blast: 'src/main/blast.ts',
      trust: 'src/main/trust.ts',
      search: 'src/search.ts',
      refresh: 'src/renderer/refresh.ts',
      'image-geometry': 'src/renderer/image-geometry.ts',
      icons: 'src/renderer/icons.ts',
    },
    bundle: true,
    platform: 'node',
    external: ['electron', 'electron-squirrel-startup'],
    format: 'cjs',
    outExtension: { '.js': '.cjs' },
    outdir: 'dist',
  }),
  build({
    entryPoints: { app: 'src/renderer/app.tsx', 'image-worker': 'src/renderer/image-worker.ts' },
    bundle: true,
    format: 'esm',
    minify: process.argv.includes('--production'),
    target: 'es2022',
    jsx: 'automatic',
    outdir: 'dist',
  }),
  copyFile('assets/icon.png', 'dist/icon.png'),
  copyFile('src/renderer/index.html', 'dist/index.html'),
  copyFile('src/main/askpass.cjs', 'dist/askpass.cjs'),
]);
