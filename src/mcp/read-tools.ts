import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { entryPaths } from '../analysis/entries.ts';
import { testEvidence } from '../analysis/tests.ts';
import { addClues, traceFlow } from '../flow/trace.ts';
import { readLocalFlow } from '../flow/local.ts';
import { neighbours, type CommitGraph } from '../graph/load.ts';
import { gapKey, type ReviewSession } from '../session/session.ts';
import { listPending } from '../session/pending.ts';
import { capList, errorResult, jsonResult, notFound, type ToolResult } from './format.ts';

const LIMIT = 200;
const PENDING_LIMIT = 50;
const GROUP_LIMIT = 50;
const limitArg = (dflt: number = LIMIT) => z.number().int().positive().optional().describe(`max items, default ${dflt}`);

export async function readLines(s: ReviewSession, path: string, g: CommitGraph = s.head): Promise<string[] | null> {
  const f = g.files.find(x => x.path === path);
  if (!f) return null;
  for await (const b of s.repo.readBlobs([f.blobSha])) {
    const text = b.content.toString('utf8');
    const lines = text.split('\n');
    if (text.endsWith('\n')) lines.pop();
    return lines;
  }
  return null;
}

export function known(s: ReviewSession, id: string): boolean {
  return s.head.symbols.has(id)
    || s.base.symbols.has(id)
    || (id.startsWith('file:') && [s.head, s.base].some(g => g.files.some(f => f.path === id.slice(5))))
    || s.analysis.areas.some(a => a.id === id)
    || s.analysis.report.layers.some(l => `layer:${l.index}` === id);
}

/** The tone the canvas shows for a node: symbols by their own state, files and areas rolled up from their head symbols. */
export function nodeTone(s: ReviewSession, id: string): 'changed' | 'neighbour' | 'faded' {
  const own = (sid: string): 'changed' | 'neighbour' | 'faded' =>
    s.analysis.changed.includes(sid) ? 'changed' : sid in s.analysis.neighbours ? 'neighbour' : 'faded';
  let paths: Set<string> | null = null;
  if (id.startsWith('file:')) paths = new Set([id.slice(5)]);
  else {
    const area = s.analysis.areas.find(a => a.id === id);
    if (area) paths = new Set(area.files);
  }
  if (paths === null) return own(id);
  let best: 'changed' | 'neighbour' | 'faded' = 'faded';
  for (const sym of s.head.symbols.values()) {
    if (!paths.has(sym.path)) continue;
    const t = own(sym.id);
    if (t === 'changed') return 'changed';
    if (t === 'neighbour') best = 'neighbour';
  }
  return best;
}

export function registerReadTools(server: McpServer, s: ReviewSession): void {
  const tool = <S extends z.ZodRawShape>(
    name: string, description: string, shape: S,
    cb: (args: z.infer<z.ZodObject<S>>) => Promise<unknown> | unknown,
  ): void => {
    server.registerTool(name, { description, inputSchema: shape }, (async (args: z.infer<z.ZodObject<S>>): Promise<ToolResult> => {
      const out = await cb(args);
      return isResult(out) ? out : jsonResult(out);
    }) as never);
  };

  tool('get_stack', 'The PR stack: base, notes, layers with change counts, and review steps with titles.', {}, () => ({
    base: s.analysis.report.base,
    notes: s.analysis.report.notes,
    layers: s.analysis.report.layers.map((l) => {
      const changes: Record<string, number> = {};
      for (const c of l.changes) changes[c.kind] = (changes[c.kind] ?? 0) + 1;
      return { index: l.index, branch: l.branch, pr: l.pr ? { number: l.pr.number, title: l.pr.title, url: l.pr.url } : null, changes };
    }),
    stories: s.analysis.stories.map(st => ({ index: st.index, title: st.title, entry: st.entry })),
    steps: s.stepsView().map(st => ({ key: st.key, story: st.story ?? null, role: st.role ?? null, text: st.text ?? null, title: st.title, items: st.items.length, lines: st.lines })),
  }));

  tool('get_overview', 'Areas of the repo with descriptions, area-to-area edges and the changed-symbol count.', { limit: limitArg() }, ({ limit }) => {
    const areas = capList(s.analysis.areas.map((a) => {
      const d = s.describe(a.id);
      return { id: a.id, dir: a.dir, files: a.files.length, description: d?.text ?? null, stale: d?.stale ?? false };
    }), limit ?? LIMIT);
    return { areas: areas.items, truncated: areas.truncated, areaEdges: s.analysis.areaEdges, changed: s.analysis.changed.length };
  });

  tool('get_node', 'Facts, description, tone, risks and tests for a node id (sym:, file:, area:, layer:).', { id: z.string() }, ({ id }) => {
    if (!known(s, id)) return notFound(id);
    const headSym = s.head.symbols.get(id);
    const sym = headSym ?? s.base.symbols.get(id);
    const tone = nodeTone(s, id);
    return {
      id, tone, ...(sym && !headSym ? { at: 'base' } : {}),
      facts: sym
        ? { kind: sym.kind, name: sym.name, qualifiedName: sym.qualifiedName, path: sym.path, startLine: sym.startLine, endLine: sym.endLine }
        : { kind: id.split(':')[0] },
      description: s.describe(id),
      risks: s.analysis.risks[id] ?? [],
      testedBy: s.analysis.tests.testedBy[id]?.tests ?? [],
    };
  });

  tool('get_source', 'Source lines prefixed "N| ", by node id or by path with startLine and endLine.', {
    id: z.string().optional(), path: z.string().optional(),
    startLine: z.number().int().positive().optional(), endLine: z.number().int().positive().optional(),
  }, async ({ id, path, startLine, endLine }) => {
    let p = path; let from = startLine; let to = endLine;
    let graph = s.head;
    if (id !== undefined) {
      const sym = s.head.symbols.get(id);
      const old = sym ? undefined : s.base.symbols.get(id);
      if (sym) { p = sym.path; from = sym.startLine; to = sym.endLine; }
      else if (old) { p = old.path; from = old.startLine; to = old.endLine; graph = s.base; }
      else if (id.startsWith('file:')) p = id.slice(5);
      else return notFound(id);
    }
    if (p === undefined) return errorResult('give an id, or path with startLine and endLine');
    const lines = await readLines(s, p, graph);
    if (!lines) return notFound(p);
    const a = from ?? 1;
    const b = Math.min(to ?? lines.length, lines.length);
    if (a > b) return errorResult(`range ${a}-${b} is outside ${p} (${lines.length} lines)`);
    const code = lines.slice(a - 1, b).map((l, i) => `${a + i}| ${l}`).join('\n');
    return { path: p, startLine: a, endLine: b, code, ...(graph === s.base ? { at: 'base' } : {}) };
  });

  tool('get_neighbors', 'Nodes within `hops` of a node over calls and references, with hop and edge kinds.', {
    id: z.string(), hops: z.number().int().positive().max(5).optional(), limit: limitArg(),
  }, ({ id, hops, limit }) => {
    if (!s.head.symbols.has(id)) return notFound(id);
    const near = neighbours(s.head, [id], hops ?? 1);
    const rows = [...near].map(([nid, hop]) => {
      const kinds = new Set<string>();
      for (const e of [...(s.head.out.get(nid) ?? []), ...(s.head.in.get(nid) ?? [])]) {
        const other = e.src === nid ? e.dst : e.src;
        if ((e.kind === 'calls' || e.kind === 'references') && (other === id || (near.get(other) ?? Infinity) < hop)) kinds.add(e.kind);
      }
      return { id: nid, hop, edgeKinds: [...kinds].sort() };
    }).sort((x, y) => x.hop - y.hop || (x.id < y.id ? -1 : 1));
    return capList(rows, limit ?? LIMIT);
  });

  tool('search_symbols', 'Symbols whose name or qualified name contains the query (case-insensitive); exact name matches first.', {
    query: z.string().min(1), limit: limitArg(),
  }, ({ query, limit }) => {
    const q = query.toLowerCase();
    const hits = [...s.head.symbols.values()]
      .filter(x => x.name.toLowerCase().includes(q) || x.qualifiedName.toLowerCase().includes(q))
      .map(x => ({ id: x.id, name: x.name, qualifiedName: x.qualifiedName, kind: x.kind, path: x.path, exact: x.name.toLowerCase() === q || x.qualifiedName.toLowerCase() === q }))
      .sort((x, y) => Number(y.exact) - Number(x.exact) || (x.id < y.id ? -1 : 1))
      .map(({ exact: _exact, ...rest }) => rest);
    return capList(hits, limit ?? LIMIT);
  });

  tool('trace_flow', 'Call path from a symbol, forward or backward, with clues for gaps (keys usable as write targets), plus its local data flow.', {
    id: z.string(), direction: z.enum(['forward', 'backward']), depth: z.number().int().positive().max(10).optional(),
  }, async ({ id, direction, depth }) => {
    const sym = s.head.symbols.get(id);
    if (!sym) return notFound(id);
    const path = await addClues(s.repo, s.head, traceFlow(s.head, id, direction, depth ?? 3));
    const local = sym.kind === 'function' || sym.kind === 'method' ? await readLocalFlow(s.repo, s.head, id) : null;
    return { ...path, gaps: path.gaps.map(g => ({ key: gapKey(g), ...g })), local };
  });

  tool('get_spec', 'Spec items, links and status, or { spec: null } when no spec was given.', {}, () => s.specView() ?? { spec: null });

  tool('get_selection', 'The nodes the reviewer currently has selected in the UI, or null.', {}, () => s.selection);

  tool('list_pending', 'Work the agent can still do: undescribed or stale nodes, gaps, questions, unlinked spec items, untitled groups and steps.', {
    limit: limitArg(PENDING_LIMIT),
    scope: z.enum(['review', 'all']).optional().describe('descriptions to list: review (changed and nearby, default) or all (every symbol and file)'),
  }, ({ limit, scope }) => listPending(s, limit ?? PENDING_LIMIT, scope ?? 'review'));

  tool('get_change_groups', `Change groups (item ids only) and review steps, with titles where written; filter by key, default ${GROUP_LIMIT} groups.`, {
    limit: z.number().int().positive().optional().describe(`max groups and steps, default ${GROUP_LIMIT}`),
    key: z.string().optional().describe('only the group or step with this key'),
  }, ({ limit, key }) => {
    const match = (k: string): boolean => key === undefined || k === key || k === `group:${key}` || k === `step:${key}`;
    const groups = capList(s.groupsView().filter(g => match(g.key)).map(g => ({ ...g, items: g.items.map(i => i.id) })), limit ?? GROUP_LIMIT);
    const steps = capList(s.stepsView().filter(st => match(st.key)), limit ?? GROUP_LIMIT);
    return { groups: groups.items, steps: steps.items, truncated: groups.truncated || steps.truncated };
  });

  tool('get_entry_paths', 'Call chains from entry points down to a symbol.', { id: z.string(), max: z.number().int().positive().optional() }, ({ id, max }) => {
    if (!s.head.symbols.has(id)) return notFound(id);
    return entryPaths(s.head, id, s.analysis.entries, max ?? 5);
  });

  tool('get_tests_for', 'Test units that reach a symbol through calls (trust: likely).', { id: z.string() }, ({ id }) => {
    if (!s.head.symbols.has(id)) return notFound(id);
    const tests = testEvidence(s.head, s.cfg, 8, [id]).testedBy.get(id) ?? [];
    return { id, tests, trust: 'likely' };
  });
}

function isResult(x: unknown): x is ToolResult {
  return typeof x === 'object' && x !== null && Array.isArray((x as ToolResult).content);
}
