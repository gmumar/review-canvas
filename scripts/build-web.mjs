import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist/web');
await rm(out, { recursive: true, force: true }); // no stale hashed assets
await mkdir(out, { recursive: true });
await build({
  entryPoints: [resolve(root, 'web/main.tsx')],
  outfile: resolve(out, 'app.js'),
  bundle: true,
  minify: true,
  sourcemap: 'linked',
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  legalComments: 'none',
  loader: { '.css': 'css', '.woff2': 'file', '.woff': 'file' },
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});
await copyFile(resolve(root, 'web/index.html'), resolve(out, 'index.html'));
await copyFile(resolve(root, 'web/favicon.svg'), resolve(out, 'favicon.svg'));
