import type { AnnotationKind, AnnotationStore, Citation } from '../annotations/store.ts';
import { neighbours, type CommitGraph } from '../graph/load.ts';

export interface WriteRequest {
  kind: AnnotationKind; target: string; text: string; citations: Citation[];
  link?: { from: string; to: string };   // for spec-link (from = spec item id), gap-link, entry-point
  data?: Record<string, unknown>;        // saved on the annotation, e.g. { item, relation } or { after }
}
export type Verdict = { ok: true } | { ok: false; reason: string };
export interface GroundingContext {
  g: CommitGraph; specItems: Set<string>; validTargets: Set<string>; // group:/step:/gap:/question:/area: ids that exist now
  annotations: AnnotationStore; lineCounts: Map<string, number>;
}

const fail = (reason: string): Verdict => ({ ok: false, reason });
const OK: Verdict = { ok: true };
const IMPLICIT_CITATION = new Set<AnnotationKind>(['group-title', 'step-title', 'narration']);
const IDENT = /^[A-Za-z_$][\w$.]*$/;

/** A node of the graph itself (sym:, file:, dir:) or an edge between two such nodes. */
function graphNodeExists(g: CommitGraph, id: string): boolean {
  if (id.startsWith('sym:')) return g.symbols.has(id);
  if (id.startsWith('file:')) return g.files.some((f) => f.path === id.slice(5));
  if (id.startsWith('dir:')) {
    const prefix = `${id.slice(4).replace(/\/$/, '')}/`;
    return g.files.some((f) => f.path.startsWith(prefix));
  }
  if (id.startsWith('edge:')) {
    const arrow = id.indexOf('->');
    return arrow > 5 && graphNodeExists(g, id.slice(5, arrow)) && graphNodeExists(g, id.slice(arrow + 2));
  }
  return false;
}

const nodeExists = (ctx: GroundingContext, id: string): boolean => graphNodeExists(ctx.g, id) || ctx.validTargets.has(id);

function pathOfNode(g: CommitGraph, id: string): string[] {
  if (id.startsWith('sym:')) {
    const s = g.symbols.get(id);
    return s ? [s.path] : [];
  }
  if (id.startsWith('file:')) return [id.slice(5)];
  if (id.startsWith('edge:')) {
    const arrow = id.indexOf('->');
    return arrow > 5 ? [...pathOfNode(g, id.slice(5, arrow)), ...pathOfNode(g, id.slice(arrow + 2))] : [];
  }
  return [];
}

function lastLine(ctx: GroundingContext, path: string): number {
  const counted = ctx.lineCounts.get(path);
  if (counted !== undefined) return counted;
  let max = 0;
  for (const s of ctx.g.symbols.values()) if (s.path === path && s.endLine > max) max = s.endLine;
  return max;
}

function citationOk(ctx: GroundingContext, c: Citation): boolean {
  if (c.node !== undefined) return nodeExists(ctx, c.node);
  if (c.path === undefined || !ctx.g.files.some((f) => f.path === c.path)) return false;
  if (c.startLine === undefined && c.endLine === undefined) return true;
  const start = c.startLine ?? 1;
  const end = c.endLine ?? start;
  return start >= 1 && start <= end && end <= lastLine(ctx, c.path);
}

const citationLabel = (c: Citation): string =>
  c.node ?? `${c.path ?? '?'}${c.startLine !== undefined ? `:${c.startLine}-${c.endLine ?? c.startLine}` : ''}`;

function levenshtein(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** Symbols named within edit distance 2 of `name`, nearest first, as "refreshToken in auth/token.ts". */
export function suggest(g: CommitGraph, name: string, max = 3): string[] {
  const found = new Map<string, { dist: number; name: string }>();
  for (const s of g.symbols.values()) {
    const dist = levenshtein(name, s.name, 2);
    if (dist <= 2) found.set(`${s.name} in ${s.path}`, { dist, name: s.name });
  }
  return [...found.entries()]
    .sort(([ka, a], [kb, b]) => a.dist - b.dist || (a.name < b.name ? -1 : a.name > b.name ? 1 : ka < kb ? -1 : ka > kb ? 1 : 0))
    .slice(0, max)
    .map(([key]) => key);
}

function checkIdentifiers(ctx: GroundingContext, w: WriteRequest): Verdict {
  const { g } = ctx;
  const paths = new Set<string>(pathOfNode(g, w.target));
  const seeds = new Set<string>();
  for (const c of w.citations) {
    if (c.path !== undefined) paths.add(c.path);
    if (c.node !== undefined) {
      for (const p of pathOfNode(g, c.node)) paths.add(p);
      seeds.add(c.node);
    }
  }
  for (const s of g.symbols.values()) if (paths.has(s.path)) seeds.add(s.id);
  const allowed = new Set<string>([...seeds, ...neighbours(g, seeds, 1).keys()]);

  const known = (token: string, inSet: (id: string) => boolean): boolean => {
    for (const s of g.symbols.values()) if ((s.name === token || s.qualifiedName === token) && inSet(s.id)) return true;
    return false;
  };

  for (const m of w.text.matchAll(/`([^`\n]+)`/g)) {
    const token = m[1]!.split('(')[0]!.trim();
    if (!IDENT.test(token) || known(token, (id) => allowed.has(id))) continue;
    const elsewhere = [...g.symbols.values()]
      .filter((s) => s.name === token || s.qualifiedName === token)
      .map((s) => s.path)
      .sort();
    if (elsewhere.length > 0) return fail(`\`${token}\` is in ${elsewhere[0]}, outside the cited code; cite it`);
    const hint = suggest(g, token, 1)[0];
    if (hint !== undefined) {
      const at = hint.indexOf(' in ');
      return fail(`\`${token}\` not found; did you mean \`${hint.slice(0, at)}\` in ${hint.slice(at + 4)}?`);
    }
  }
  return OK;
}

function checkLinks(ctx: GroundingContext, w: WriteRequest): Verdict {
  const { link } = w;
  if (w.kind === 'spec-link') {
    if (!link) return fail('spec-link needs a link');
    if (!ctx.specItems.has(link.from)) return fail(`spec item ${link.from} not found`);
    if (!nodeExists(ctx, link.to)) return fail(`node ${link.to} not found`);
    const item = w.data?.item;
    if (item !== undefined && item !== link.from) return fail(`data.item ${String(item)} does not match link.from ${link.from}`);
    if (ctx.annotations.wasRejected('spec-link', w.target, link.from)) return fail('previously rejected by the reviewer');
  } else if (w.kind === 'gap-link') {
    if (!link) return fail('gap-link needs a link');
    if (!w.target.startsWith('gap:') || !ctx.validTargets.has(w.target)) return fail(`gap ${w.target} not found`);
    if (!nodeExists(ctx, link.to)) return fail(`node ${link.to} not found`);
    if (ctx.annotations.wasRejected('gap-link', w.target, link.to)) return fail('previously rejected by the reviewer');
  } else if (w.kind === 'entry-point') {
    const kind = ctx.g.symbols.get(w.target)?.kind;
    if (kind !== 'function' && kind !== 'method') return fail(`entry point ${w.target} must be a function or method`);
  }
  return OK;
}

export function validateWrite(ctx: GroundingContext, w: WriteRequest): Verdict {
  if (!nodeExists(ctx, w.target)) return fail(`target ${w.target} not found`);

  if (w.citations.length === 0 && !IMPLICIT_CITATION.has(w.kind)) {
    return fail(`citation required; none given for ${w.target} at ${ctx.g.commit.slice(0, 7)}`);
  }
  for (const c of w.citations) {
    if (!citationOk(ctx, c)) return fail(`citation ${citationLabel(c)} not found at ${ctx.g.commit.slice(0, 7)}`);
  }

  const ids = checkIdentifiers(ctx, w);
  if (!ids.ok) return ids;
  return checkLinks(ctx, w);
}
