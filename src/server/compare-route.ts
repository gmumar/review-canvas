import type { IncomingMessage, ServerResponse } from 'node:http';
import { fetchPrHead, isDirty, listBranches, snapshotWorktree } from '../git/compare.ts';
import { openRepo } from '../git/repo.ts';
import { fetchOpenPrs } from '../stack/github.ts';
import type { CompareChoice, CompareHead, CompareState } from './compare.ts';
import { addRoute, type RouteContext } from './http.ts';
import { BodyTooLargeError, readJson, sendJson } from './util.ts';

const PR_CACHE_MS = 30_000;
let registered = false;

class Bad extends Error {}

type Pr = { number: number; title: string; branch: string; base: string };

/** The open PRs, or null when there is no gh or fetching is off. Cached for a short while. */
async function prsOf(c: CompareState): Promise<Pr[] | null> {
  if (!c.host.fetch) return null;
  if (c.prs && Date.now() - c.prs.at < PR_CACHE_MS) return c.prs.list;
  const found = await fetchOpenPrs(c.host.gh);
  const list = found === null ? null : found.map(p => ({ number: p.number, title: p.title, branch: p.headRefName, base: p.baseRefName }));
  c.prs = { at: Date.now(), list };
  return list;
}

async function describe(c: CompareState) {
  const repo = await openRepo(c.host.repoDir);
  return {
    base: c.current.base, head: c.current.head,
    branches: await listBranches(repo.dir, await repo.currentBranch()),
    dirty: await isDirty(repo.dir),
    prs: await prsOf(c),
    running: c.running,
  };
}

/** Reads the request body into a choice, checking it against the real branches and PRs. Throws Bad for a bad request. */
async function parse(c: CompareState, v: unknown): Promise<{ base: string; head: CompareHead; pr?: Pr }> {
  const b = v as { base?: unknown; head?: { kind?: unknown; name?: unknown; number?: unknown } | null } | null;
  if (typeof b?.base !== 'string' || typeof b.head !== 'object' || b.head === null) throw new Bad('body must be {base, head}');
  const repo = await openRepo(c.host.repoDir);
  const names = new Set((await listBranches(repo.dir, null)).map(x => x.name));
  if (b.base !== 'HEAD' && !names.has(b.base)) throw new Bad(`unknown base branch: ${b.base}`);
  const h = b.head;
  if (h.kind === 'branch') {
    if (typeof h.name !== 'string' || !names.has(h.name)) throw new Bad(`unknown branch: ${String(h.name)}`);
    return { base: b.base, head: { kind: 'branch', name: h.name } };
  }
  if (h.kind === 'pr') {
    const pr = typeof h.number === 'number' ? (await prsOf(c))?.find(p => p.number === h.number) : undefined;
    if (!pr) throw new Bad(`unknown PR: ${String(h.number)}`);
    return { base: b.base, head: { kind: 'pr', number: pr.number, branch: pr.branch }, pr };
  }
  if (h.kind === 'worktree') {
    if (!(await isDirty(repo.dir))) throw new Bad('no uncommitted changes to compare');
    return { base: b.base, head: { kind: 'worktree' } };
  }
  throw new Bad('head.kind must be branch, pr or worktree');
}

/** Turns a validated choice into the branch or sha to open, and a label for it when it has no branch. */
async function topOf(c: CompareState, p: { head: CompareHead; pr?: Pr }): Promise<{ top: string; label?: string }> {
  const dir = c.host.repoDir;
  if (p.head.kind === 'branch') return { top: p.head.name };
  if (p.head.kind === 'worktree') return { top: await snapshotWorktree(dir), label: 'current changes' };
  const repo = await openRepo(dir);
  const branch = p.head.branch;
  if ((await repo.refExists(branch)) || (await repo.refExists(`origin/${branch}`))) return { top: branch };
  return { top: await fetchPrHead(dir, p.head.number), label: branch };
}

/** GET and POST /api/compare. Idempotent. */
export function registerCompareRoute(): void {
  if (registered) return;
  registered = true;
  const need = (res: ServerResponse, ctx: RouteContext): CompareState | null => {
    if (ctx.compare) return ctx.compare;
    sendJson(res, 503, { error: 'comparing is not available' });
    return null;
  };

  addRoute('GET', '/api/compare', async (_req, res, ctx) => {
    const c = need(res, ctx);
    if (c) sendJson(res, 200, await describe(c));
  });

  addRoute('POST', '/api/compare', async (req: IncomingMessage, res, ctx) => {
    const c = need(res, ctx);
    if (!c) return;
    let body: unknown;
    try { body = await readJson(req); } catch (err) {
      return err instanceof BodyTooLargeError ? sendJson(res, 413, { error: 'body too large' }) : sendJson(res, 400, { error: 'invalid JSON body' });
    }
    if (c.running) return sendJson(res, 409, { error: 'a comparison is already loading' });
    let p;
    try { p = await parse(c, body); } catch (err) {
      if (err instanceof Bad) return sendJson(res, 400, { error: err.message });
      throw err;
    }
    c.running = true;
    const events = ctx.session.events;
    events.emit('compare', { state: 'running' });
    try {
      const { top, label } = await topOf(c, p);
      const next = await c.host.open({ top, base: p.base, label });
      const choice: CompareChoice = { base: p.base, head: p.head };
      await ctx.swap(next);
      c.current = choice;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      events.emit('compare', { state: 'failed', error });
      return sendJson(res, 500, { error });
    } finally {
      c.running = false;
    }
    sendJson(res, 200, { ok: true });
  });
}
