import type { IncomingMessage, ServerResponse } from 'node:http';
import { blastRadius } from '../analysis/blast.ts';
import { entryPaths } from '../analysis/entries.ts';
import { readingPath, type ReadingOrder } from '../analysis/reading.ts';
import { isTestSymbol, testEvidence } from '../analysis/tests.ts';
import { compareFlows, idMapFrom } from '../flow/compare.ts';
import { addClues, traceFlow, type FlowPath } from '../flow/trace.ts';
import { known, nodeTone } from '../mcp/read-tools.ts';
import type { ReviewSession } from '../session/session.ts';
import { gapKey } from '../session/session.ts';
import { buildView, type LayerMode } from '../view/graph-view.ts';
import { symbolDiff } from '../view/diff.ts';
import { buildScreen, screensForSteps, type Scope } from '../view/screen.ts';
import { buildTree } from '../view/tree.ts';
import { search } from '../view/search.ts';
import { addRoute, type RouteContext } from './http.ts';
import { BodyTooLargeError, readJson, sendJson } from './util.ts';

let registered = false;
const PING_MS = 15_000;
const TRACE_DEPTH = 5;
const ORDERS: ReadingOrder[] = ['steps', 'spec', 'tests-first', 'by-pr'];
const MAX_EXPAND = 50;
const MAX_SELECT = 200;
const MAX_QUERY = 200;
const EVENTS = ['annotation', 'question', 'selection', 'agent', 'compare'] as const;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const notFound = (id: string): HttpError => new HttpError(404, `not found: ${id}`);

type Handler = (req: IncomingMessage, res: ServerResponse, ctx: RouteContext) => Promise<unknown> | unknown;

/** Registers a token-protected JSON route; thrown HttpErrors become their status. */
function json(method: string, pattern: string, fn: Handler): void {
  addRoute(method, pattern, async (req, res, ctx) => {
    try {
      sendJson(res, 200, await fn(req, res, ctx));
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      throw err;
    }
  });
}

const restId = (ctx: RouteContext): string => {
  try { return decodeURIComponent(ctx.params.rest ?? ''); } catch { throw new HttpError(400, 'bad id encoding'); }
};

function parseLayers(v: string | null): LayerMode {
  if (v === null || v === 'stack') return { kind: 'stack' };
  const m = /^(one|upto):(\d+)$/.exec(v);
  if (!m) throw new HttpError(400, `bad layers: ${v}`);
  return { kind: m[1] === 'one' ? 'one' : 'upTo', layer: Number(m[2]) };
}

function stackOf(s: ReviewSession) {
  return {
    base: s.analysis.report.base,
    explore: s.analysis.report.explore,
    head: s.head.commit,
    source: s.analysis.report.source,
    notes: s.analysis.report.notes,
    layers: s.analysis.report.layers.map((l) => {
      const changes: Record<string, number> = {};
      for (const c of l.changes) changes[c.kind] = (changes[c.kind] ?? 0) + 1;
      return { index: l.index, branch: l.branch, pr: l.pr ? { number: l.pr.number, title: l.pr.title, url: l.pr.url } : null, changes };
    }),
    steps: s.analysis.steps.length,
  };
}

function nodeOf(s: ReviewSession, id: string) {
  // The imports or other lines of a file: nothing to describe or trace, only its lines.
  const rest = /^rest:(imports|other):(.+)$/.exec(id);
  if (rest !== null) {
    return {
      id, at: 'head', tone: 'faded', facts: { kind: rest[1] === 'imports' ? 'imports' : 'other lines', path: rest[2]! }, descriptions: [], risks: [],
      testedBy: [], spec: [], groups: [], steps: [], questions: [], blast: { hits: [], more: 0 },
    };
  }
  if (!known(s, id)) throw notFound(id);
  const headSym = s.head.symbols.get(id);
  const sym = headSym ?? s.base.symbols.get(id);
  const path = sym?.path ?? (id.startsWith('file:') ? id.slice(5) : null);
  const specView = s.specView();
  return {
    id, at: sym && !headSym ? 'base' : 'head', tone: nodeTone(s, id),
    facts: sym
      ? { kind: sym.kind, name: sym.name, qualifiedName: sym.qualifiedName, path: sym.path, startLine: sym.startLine, endLine: sym.endLine }
      : id.startsWith('file:') ? { kind: 'file', path: id.slice(5) } : { kind: id.split(':')[0] },
    descriptions: s.annotationsFor(id).filter(a => a.kind === 'description'),
    risks: s.analysis.risks[id] ?? [],
    testedBy: s.analysis.tests.testedBy[id]?.tests ?? [],
    spec: specView ? specView.links.filter(l => l.target === id || (path !== null && l.target === `file:${path}`)) : [],
    groups: s.groupsView().filter(g => g.items.some(i => i.id === id)).map(g => ({ key: g.key, id: g.id, title: g.title })),
    steps: s.stepsView().filter(st => st.items.includes(id)).map(st => ({ key: st.key, id: st.id, title: st.title })),
    questions: s.annotations.questions().filter(q => q.target === id),
    // Only a changed function can break its callers; anything else has an empty blast radius.
    blast: headSym && s.analysis.changed.includes(id)
      ? blastRadius(s.head, id, new Set(s.analysis.changed), (x) => isTestSymbol(x, s.cfg))
      : { hits: [], more: 0 },
  };
}

/** Symbols and files matching `q`, for the Cmd-K box. Changed ones rank first among equal matches. */
function searchOf(s: ReviewSession, q: string) {
  const changedSyms = new Set(s.analysis.changed);
  const changedPaths = new Set([...Object.keys(s.analysis.changedLineNos), ...s.analysis.changed.map((id) => s.head.symbols.get(id)?.path ?? '')]);
  return { q, hits: search(s.head, q, (id) => id.startsWith('file:') ? changedPaths.has(id.slice(5)) : changedSyms.has(id)) };
}

function reading(s: ReviewSession, order: ReadingOrder) {
  const { analysis, head } = s;
  const stepKey = new Map(s.stepsView().map(st => [st.id, st.key]));
  const steps = readingPath({
    items: analysis.spec?.items ?? [], links: analysis.spec?.links ?? [], groups: analysis.groups, steps: analysis.steps,
    head, entries: new Set(analysis.entries.map(e => e.id)),
  }, order);
  return steps.map((r) => {
    const key = stepKey.get(r.step);
    const narration = key === undefined ? [] : s.annotations.list({ kind: 'narration', target: key }).filter(a => a.status !== 'rejected');
    return { ...r, narration: narration.at(-1) ?? null };
  });
}

/** The most recent MAX_EXPAND expand ids (the client appends newest last). */
export function lastExpand(ids: string[]): string[] {
  return ids.slice(-MAX_EXPAND);
}

/** Adds `key` and `filled` to each gap; a gap with an active or accepted gap-link becomes an AI edge and its target joins the path. */
export function applyGapLinks(p: FlowPath, links: Map<string, { to: string; annotationId: number }>) {
  const nodes = [...p.nodes];
  const edges = [...p.edges];
  const gaps = p.gaps.map((g) => {
    const key = gapKey(g);
    const link = links.get(key) ?? null;
    if (link) {
      if (!nodes.includes(link.to)) nodes.push(link.to);
      edges.push(p.direction === 'forward' ? { src: g.at, dst: link.to, trust: 'ai' } : { src: link.to, dst: g.at, trust: 'ai' });
    }
    return { key, ...g, filled: link };
  });
  return { ...p, nodes, edges, gaps };
}

async function trace(s: ReviewSession, id: string, dir: 'forward' | 'backward', before: boolean) {
  if (!s.head.symbols.has(id) && !s.base.symbols.has(id)) throw notFound(id);
  const links = new Map<string, { to: string; annotationId: number }>();
  for (const a of s.annotations.list({ kind: 'gap-link' })) {
    const to = a.data?.to;
    if ((a.status === 'active' || a.status === 'accepted') && typeof to === 'string') links.set(a.target, { to, annotationId: a.id });
  }
  const withKeys = (p: FlowPath) => applyGapLinks(p, links);
  const after = await addClues(s.repo, s.head, traceFlow(s.head, id, dir, TRACE_DEPTH));
  if (!before) return withKeys(after);
  const changes = s.analysis.report.layers.flatMap(l => l.changes);
  const baseId = changes.find(c => c.id === id)?.baseId ?? id;
  // A symbol added in head has no base counterpart: its "before" is empty.
  const beforePath: FlowPath = s.base.symbols.has(baseId)
    ? await addClues(s.repo, s.base, traceFlow(s.base, baseId, dir, TRACE_DEPTH))
    : { start: id, direction: dir, nodes: [], edges: [], gaps: [] };
  const map = idMapFrom(changes);
  const inTrace = new Set([...beforePath.nodes.map((n) => map.get(n) ?? n), ...after.nodes]);
  const changed = [...inTrace, ...beforePath.nodes].filter((n) => nodeTone(s, n) === 'changed');
  // Each before-trace node that still exists in head, by its head id (renames and moves); removed ones are absent.
  const headIds: Record<string, string> = {};
  for (const n of beforePath.nodes) { const h = map.get(n) ?? n; if (s.head.symbols.has(h)) headIds[n] = h; }
  return { before: withKeys(beforePath), after: withKeys(after), diff: compareFlows(beforePath, after, map), changed: [...new Set(changed)], headIds };
}

/** Streams session events as server-sent events; listeners go away when the client does. */
function events(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const bus = ctx.session.events;
  const listeners = EVENTS.map((name) => {
    const fn = (payload: unknown): void => { res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`); };
    bus.on(name, fn);
    return [name, fn] as const;
  });
  const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
  const close = (): void => {
    clearInterval(ping);
    for (const [name, fn] of listeners) bus.off(name, fn);
  };
  req.on('close', close);
  res.on('close', close);
  res.write(': open\n\n');
}

/** Registers the canvas API routes (all token-protected). Idempotent. */
export function registerApi(): void {
  if (registered) return;
  registered = true;

  json('GET', '/api/stack', (_req, _res, ctx) => stackOf(ctx.session));
  json('GET', '/api/view', (_req, _res, ctx) => {
    const expand = lastExpand((ctx.url.searchParams.get('expand') ?? '').split(',').filter(id => id && known(ctx.session, id)));
    return buildView(ctx.session, { expand, layers: parseLayers(ctx.url.searchParams.get('layers')) });
  });
  json('GET', '/api/node/*', (_req, _res, ctx) => nodeOf(ctx.session, restId(ctx)));
  json('GET', '/api/diff/*', async (_req, _res, ctx) => {
    const id = restId(ctx);
    try { return await symbolDiff(ctx.session, id); } catch (err) {
      if (err instanceof Error && err.message.startsWith('not found:')) throw notFound(id);
      throw err;
    }
  });
  json('GET', '/api/search', (_req, _res, ctx) => searchOf(ctx.session, (ctx.url.searchParams.get('q') ?? '').slice(0, MAX_QUERY)));
  json('GET', '/api/spec', (_req, _res, ctx) => ctx.session.specView() ?? { spec: null });
  json('GET', '/api/screen', async (_req, _res, ctx) => {
    const at = ctx.url.searchParams.get('at') ?? 'root';
    const page = Number(ctx.url.searchParams.get('page') ?? '0');
    if (!Number.isInteger(page) || page < 0) throw new HttpError(400, `bad page: ${ctx.url.searchParams.get('page')}`);
    const order = ctx.url.searchParams.get('order') ?? 'steps';
    if (!ORDERS.includes(order as ReadingOrder)) throw new HttpError(400, `bad order: ${order}`);
    const stepOrder = order === 'steps' ? null : reading(ctx.session, order as ReadingOrder).map((r) => r.step);
    const scope = parseScope(ctx.url.searchParams.get('scope'));
    try { return await buildScreen(ctx.session, at, { layers: parseLayers(ctx.url.searchParams.get('layers')), page, stepOrder, scope }); } catch (err) {
      if (err instanceof Error && err.message === 'unknown screen') throw notFound(at);
      throw err;
    }
  });
  json('GET', '/api/tree', (_req, _res, ctx) => {
    const list = (name: string): string[] => (ctx.url.searchParams.get(name) ?? '').split(',').filter((id) => id).slice(0, MAX_TREE_IDS);
    return buildTree(ctx.session, { open: list('open'), keep: list('keep'), layers: parseLayers(ctx.url.searchParams.get('layers')), flow: ctx.url.searchParams.get('flow') === '1', scope: parseScope(ctx.url.searchParams.get('scope')) });
  });
  json('GET', '/api/groups', (_req, _res, ctx) => {
    const targets = screensForSteps(ctx.session, parseLayers(ctx.url.searchParams.get('layers')), parseScope(ctx.url.searchParams.get('scope')));
    return {
      groups: ctx.session.groupsView(),
      stories: ctx.session.analysis.stories,
      steps: ctx.session.stepsView().map(st => ({ ...st, ...(targets.get(st.id) ?? { at: 'root', page: 0, lit: [] }) })),
    };
  });
  json('GET', '/api/reading', (_req, _res, ctx) => {
    const order = ctx.url.searchParams.get('order') ?? 'steps';
    if (!ORDERS.includes(order as ReadingOrder)) throw new HttpError(400, `bad order: ${order}`);
    return { order, steps: reading(ctx.session, order as ReadingOrder) };
  });
  json('GET', '/api/trace', (_req, _res, ctx) => {
    const id = ctx.url.searchParams.get('id');
    if (!id) throw new HttpError(400, 'id is required');
    const dir = ctx.url.searchParams.get('dir') ?? 'forward';
    if (dir !== 'forward' && dir !== 'backward') throw new HttpError(400, `bad dir: ${dir}`);
    return trace(ctx.session, id, dir, ctx.url.searchParams.get('before') === '1');
  });
  json('GET', '/api/paths/*', (_req, _res, ctx) => {
    const id = restId(ctx);
    const { session: s } = ctx;
    if (!s.head.symbols.has(id)) throw notFound(id);
    return { id, paths: entryPaths(s.head, id, s.analysis.entries, s.cfg.maxEntryPaths) };
  });
  json('GET', '/api/tests/*', (_req, _res, ctx) => {
    const id = restId(ctx);
    const { session: s } = ctx;
    if (!s.head.symbols.has(id)) throw notFound(id);
    return { id, tests: testEvidence(s.head, s.cfg, 8, [id]).testedBy.get(id) ?? [], trust: 'likely' };
  });
  json('POST', '/api/select', async (req, _res, ctx) => {
    const v = await body<{ nodes?: unknown }>(req);
    if (!Array.isArray(v?.nodes) || !v.nodes.every(n => typeof n === 'string')) throw new HttpError(400, 'body must be {nodes: string[]}');
    ctx.session.select((v.nodes as string[]).filter(id => known(ctx.session, id)).slice(0, MAX_SELECT));
    return { ok: true };
  });
  json('POST', '/api/review', async (req, _res, ctx) => {
    const v = await body<{ id?: unknown; status?: unknown }>(req);
    if (typeof v?.id !== 'number' || (v.status !== 'accepted' && v.status !== 'rejected')) {
      throw new HttpError(400, "body must be {id: number, status: 'accepted'|'rejected'}");
    }
    if (!ctx.session.annotations.list().some(a => a.id === v.id)) throw notFound(`annotation ${v.id}`);
    return ctx.session.review(v.id, v.status);
  });
  addRoute('GET', '/api/events', events);
}

/** Ids accepted in each of the tree route's lists. */
const MAX_TREE_IDS = 50;

function parseScope(v: string | null): Scope {
  if (v === null || v === 'changes') return 'changes';
  if (v === 'all') return 'all';
  throw new HttpError(400, `bad scope: ${v}`);
}

async function body<T>(req: IncomingMessage): Promise<T | undefined> {
  try { return (await readJson(req)) as T | undefined; } catch (err) { throw err instanceof BodyTooLargeError ? new HttpError(413, 'body too large') : new HttpError(400, 'invalid JSON body'); }
}
