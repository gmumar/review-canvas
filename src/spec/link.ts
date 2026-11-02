import type { GraphSymbol } from '../graph/types.ts';
import type { SpecItem } from './parse.ts';

export interface SpecLink { item: string; target: string; via: 'path' | 'symbol' | 'spec-id'; trust: 'likely'; evidence: string }
export interface LinkContext {
  paths: string[]; symbols: GraphSymbol[]; changedIds: Set<string>;
  texts: { layer: number; text: string }[]; // commit messages and PR bodies
}

const SPEC_ID = /\bS\d+(?:\.\d+)*(?::\d+(?:\.\d+)*)?\b/g;

/** A bare top-level id counts only as `[S3]`, `(S3)` or `§S3`. */
function isMarked(text: string, index: number, id: string): boolean {
  const before = text[index - 1];
  const after = text[index + id.length];
  return before === '§' || (before === '[' && after === ']') || (before === '(' && after === ')');
}

interface Token { text: string; code: boolean }

function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(/`([^`]+)`/g)) out.push({ text: m[1].trim(), code: true });
  const rest = text.replace(/`[^`]*`/g, ' ');
  for (const raw of rest.split(/\s+/)) {
    const t = raw.replace(/^[("'[<]+/, '').replace(/[.,;:!?)"'\]>]+$/, '');
    if (t) out.push({ text: t, code: false });
  }
  return out;
}

function looksLikeCode(t: string): boolean {
  return /^[\w$.]+$/.test(t) && (t.includes('.') || t.includes('_') || /[a-z][A-Z]/.test(t));
}

export function linkSpec(items: SpecItem[], ctx: LinkContext): SpecLink[] {
  const pathSet = new Set(ctx.paths);
  const byName = new Map<string, GraphSymbol[]>();
  for (const s of ctx.symbols) {
    for (const key of new Set([s.name, s.qualifiedName])) {
      const list = byName.get(key) ?? [];
      list.push(s);
      byName.set(key, list);
    }
  }
  const links: SpecLink[] = [];
  const seen = new Set<string>();
  const add = (item: string, target: string, via: SpecLink['via'], evidence: string) => {
    const key = `${item}\0${target}\0${via}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ item, target, via, trust: 'likely', evidence });
  };

  for (const item of items) {
    for (const tok of tokens(item.text)) {
      // paths
      if (pathSet.has(tok.text)) add(item.id, `file:${tok.text}`, 'path', tok.text);
      else if (tok.code && !tok.text.includes('/') && /\.\w+$/.test(tok.text)) {
        const hits = ctx.paths.filter((p) => p.endsWith(`/${tok.text}`));
        if (hits.length === 1) add(item.id, `file:${hits[0]}`, 'path', tok.text);
      }
      // symbols
      const name = tok.code ? tok.text.replace(/\(\)$/, '') : tok.text;
      if (!tok.code && !looksLikeCode(name)) continue;
      let hits = byName.get(name) ?? [];
      if (hits.length > 3) hits = hits.filter((s) => ctx.changedIds.has(s.id));
      if (hits.length > 3) continue;
      for (const s of hits) add(item.id, s.id, 'symbol', tok.text);
    }
    for (const t of ctx.texts) {
      for (const m of t.text.matchAll(SPEC_ID)) {
        if (m[0] !== item.id) continue;
        if (!/[.:]/.test(m[0]) && !isMarked(t.text, m.index!, m[0])) continue; // a bare `S3` is also an ordinary word
        add(item.id, `layer:${t.layer}`, 'spec-id', m[0]);
      }
    }
  }
  return links;
}

export function specCoverage(items: SpecItem[], links: SpecLink[], changedIds: Set<string>, changedPaths: Set<string>):
  { status: Record<string, 'covered' | 'not-touched'>; notInSpec: string[] } {
  const parentOf = new Map(items.map((i) => [i.id, i.parent]));
  const covered = new Set<string>();
  for (const l of links) {
    const hit = l.target.startsWith('layer:') ||
      (l.target.startsWith('file:') && changedPaths.has(l.target.slice(5))) ||
      changedIds.has(l.target);
    if (!hit) continue;
    for (let id: string | null | undefined = l.item; id && !covered.has(id); id = parentOf.get(id)) covered.add(id);
  }
  const status: Record<string, 'covered' | 'not-touched'> = {};
  for (const i of items) status[i.id] = covered.has(i.id) ? 'covered' : 'not-touched';

  const linked = new Set(links.filter((l) => l.via !== 'spec-id').map((l) => l.target));
  const notInSpec = [...changedIds].filter((id) => {
    if (!id.startsWith('sym:') || linked.has(id)) return false;
    return !linked.has(`file:${id.slice(4, id.indexOf('#'))}`);
  }).sort();
  return { status, notInSpec };
}
