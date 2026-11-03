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
    const dir = id.slice(4).replace(/\/$/, '');
    if (dir === '.') return g.files.length > 0;
    const prefix = `${dir}/`;
    return g.files.some((f) => f.path.startsWith(prefix));
  }
  if (id.startsWith('edge:')) {
    const arrow = id.indexOf('->');
    if (arrow <= 5) return false;
    const src = id.slice(5, arrow);
    const dst = id.slice(arrow + 2);
    return graphNodeExists(g, src) && graphNodeExists(g, dst) && (g.out.get(src) ?? []).some((e) => e.dst === dst);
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

const CITABLE = ['sym:', 'file:', 'dir:', 'area:', 'edge:'];

function rangeOk(ctx: GroundingContext, c: Citation, path: string): boolean {
  if (c.startLine === undefined && c.endLine === undefined) return true;
  const start = c.startLine ?? 1;
  const end = c.endLine ?? start;
  return start >= 1 && start <= end && end <= lastLine(ctx, path);
}

/** A citation names code: a code node (not a question, group, step or gap), a path, or both, consistently. */
function citationOk(ctx: GroundingContext, c: Citation): boolean {
  if (c.node !== undefined) {
    if (!CITABLE.some((p) => c.node!.startsWith(p)) || !nodeExists(ctx, c.node)) return false;
    if (c.path === undefined) return true;
    if (!ctx.g.files.some((f) => f.path === c.path) || !rangeOk(ctx, c, c.path)) return false;
    return !(c.node.startsWith('sym:') || c.node.startsWith('file:')) || pathOfNode(ctx.g, c.node).includes(c.path);
  }
  if (c.path === undefined || !ctx.g.files.some((f) => f.path === c.path)) return false;
  return rangeOk(ctx, c, c.path);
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

/** Edit distance allowed for a token: none for short ones, so `id` or `ok` never match `_t`. */
const allowedDistance = (name: string): number => (name.length <= 3 ? 0 : name.length <= 6 ? 1 : 2);

const SKIPPED = new Set(('None True False null undefined true false self this super str int float bool dict list set tuple '
  + 'string number boolean object any void nil err error ok id').split(' '));

/** Symbols named close to `name` (same first letter), nearest first, as "refreshToken in auth/token.ts". */
export function suggest(g: CommitGraph, name: string, max = 3): string[] {
  if (SKIPPED.has(name)) return [];
  const limit = allowedDistance(name);
  const found = new Map<string, { dist: number; name: string }>();
  for (const s of g.symbols.values()) {
    if (s.name[0]?.toLowerCase() !== name[0]?.toLowerCase()) continue;
    const dist = levenshtein(name, s.name, limit);
    if (dist <= limit) found.set(`${s.name} in ${s.path}`, { dist, name: s.name });
  }
  return [...found.entries()]
    .sort(([ka, a], [kb, b]) => a.dist - b.dist || (a.name < b.name ? -1 : a.name > b.name ? 1 : ka < kb ? -1 : ka > kb ? 1 : 0))
    .slice(0, max)
    .map(([key]) => key);
}

/** The code name a backticked span starts with: no await/new prefix, no generics, call or index suffix. */
function spanToken(span: string): string {
  let s = span.trim();
  for (let again = true; again;) {
    again = false;
    for (const kw of ['await ', 'new ', 'return ', 'yield ']) {
      if (s.startsWith(kw)) { s = s.slice(kw.length).trimStart(); again = true; }
    }
  }
  const cut = s.search(/[<(\[]|::|->/);
  return (cut < 0 ? s : s.slice(0, cut)).trim();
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

  const didYouMean = (shown: string, name: string): Verdict | null => {
    const hint = suggest(g, name, 1)[0];
    if (hint === undefined) return null;
    const at = hint.indexOf(' in ');
    return fail(`\`${shown}\` not found; did you mean \`${hint.slice(0, at)}\` in ${hint.slice(at + 4)}?`);
  };

  for (const m of w.text.matchAll(/`([^`\n]+)`/g)) {
    const token = spanToken(m[1]!);
    if (!IDENT.test(token) || SKIPPED.has(token)) continue;
    if (token.includes('.')) {
      // A dotted path (obj.method): judged by its last segment only, never by the "cite it" rule.
      const last = token.slice(token.lastIndexOf('.') + 1);
      if (last === '' || SKIPPED.has(last)) continue;
      const named = [...g.symbols.values()].some((s) => s.name === last || s.qualifiedName === token);
      if (named) continue;
      const v = didYouMean(token, last);
      if (v) return v;
      continue;
    }
    if (known(token, (id) => allowed.has(id))) continue;
    const elsewhere = [...g.symbols.values()]
      .filter((s) => s.name === token || s.qualifiedName === token)
      .map((s) => s.path)
      .sort();
    if (elsewhere.length > 0) return fail(`\`${token}\` is in ${elsewhere[0]}, outside the cited code; cite it`);
    const v = didYouMean(token, token);
    if (v) return v;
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

const ONE_LINE = new Set<AnnotationKind>(['description', 'group-title', 'step-title']);

export function validateWrite(ctx: GroundingContext, w: WriteRequest): Verdict {
  if (!nodeExists(ctx, w.target)) return fail(`target ${w.target} not found`);
  if (ONE_LINE.has(w.kind) && w.text.includes('\n')) return fail('must be one line');
  if (typeof w.data?.after === 'string' && w.data.after.includes('\n')) return fail('after must be one line');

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
