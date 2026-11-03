// Usage: node scripts/shot.mjs <url> <out.png> [width height]
// Screenshots a page with headless Chrome. Used by implementers and the controller; it has no test.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [url, out, w = '1280', h = '800'] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node scripts/shot.mjs <url> <out.png> [width height]');
  process.exit(2);
}
const chrome = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome';
const profile = mkdtempSync(join(tmpdir(), 'rc-shot-'));
let status = 0;
try {
  const r = spawnSync(chrome, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--virtual-time-budget=8000',
    `--window-size=${w},${h}`, `--user-data-dir=${profile}`, `--screenshot=${resolve(out)}`, url,
  ], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: 60_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) { console.error(r.stderr); status = r.status ?? 1; } else console.log(resolve(out));
} finally {
  rmSync(profile, { recursive: true, force: true });
}
process.exitCode = status;
