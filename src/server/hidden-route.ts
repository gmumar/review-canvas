import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { storePathFor } from '../store/location.ts';
import { addRoute } from './http.ts';
import { BodyTooLargeError, readJson, sendJson } from './util.ts';

const MAX_IDS = 500;
const MAX_TEXT = 500;

let registered = false;

/** Hidden canvas boxes for a repo, id -> label, kept next to its store so they survive restarts. */
export async function hiddenPathFor(repoDir: string): Promise<string> {
  return join(dirname(await storePathFor(repoDir)), 'hidden.json');
}

export async function readHidden(repoDir: string): Promise<Record<string, string>> {
  try {
    const v = JSON.parse(await readFile(await hiddenPathFor(repoDir), 'utf8')) as unknown;
    return isHidden(v) ? v : {};
  } catch {
    return {};
  }
}

function isHidden(v: unknown): v is Record<string, string> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const entries = Object.entries(v);
  return entries.length <= MAX_IDS && entries.every(([k, l]) => k.length > 0 && k.length <= MAX_TEXT && typeof l === 'string' && l.length <= MAX_TEXT);
}

/** GET /api/hidden -> {hidden}; POST /api/hidden {hidden} replaces the set. Idempotent. */
export function registerHiddenRoute(): void {
  if (registered) return;
  registered = true;
  addRoute('GET', '/api/hidden', async (_req, res, ctx) => sendJson(res, 200, { hidden: await readHidden(ctx.session.repo.dir) }));
  addRoute('POST', '/api/hidden', async (req, res, ctx) => {
    let v: { hidden?: unknown };
    try { v = (await readJson(req)) as typeof v; } catch (err) { return err instanceof BodyTooLargeError ? sendJson(res, 413, { error: 'body too large' }) : sendJson(res, 400, { error: 'invalid JSON body' }); }
    if (!isHidden(v?.hidden)) return sendJson(res, 400, { error: `body must be {hidden: {id: label}} with at most ${MAX_IDS} entries` });
    const file = await hiddenPathFor(ctx.session.repo.dir);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(v.hidden));
    sendJson(res, 200, { hidden: v.hidden });
  });
}
