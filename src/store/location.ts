import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { chmod, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function reviewCanvasHome(): string {
  return process.env.REVIEW_CANVAS_HOME || join(homedir(), '.cache', 'review-canvas');
}

/** Creates a directory (and parents) readable only by this user. An existing one is narrowed to 0700 too. */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(dir, 0o700);
}

export function ensurePrivateDirSync(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(dir, 0o700);
}

/** The per-repo store path. Its folder and the home above it are made private (0700) on the way. */
export async function storePathFor(repoDir: string): Promise<string> {
  const root = reviewCanvasHome();
  const real = await realpath(repoDir);
  const id = createHash('sha1').update(real).digest('hex').slice(0, 16);
  const file = join(root, id, 'graph.sqlite');
  await ensurePrivateDir(root);
  await ensurePrivateDir(dirname(file));
  return file;
}
