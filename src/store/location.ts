import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export async function storePathFor(repoDir: string): Promise<string> {
  const root = process.env.REVIEW_CANVAS_HOME || join(homedir(), '.cache', 'review-canvas');
  const real = await realpath(repoDir);
  const id = createHash('sha1').update(real).digest('hex').slice(0, 16);
  return join(root, id, 'graph.sqlite');
}
