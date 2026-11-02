import type { SymbolChange } from '../diff/symbols.ts';
import { getSymbols } from '../index/indexer.ts';
import { symbolTokensMany } from '../index/extract.ts';
import { loadLanguage } from '../lang/registry.ts';
import type { Repo } from '../git/repo.ts';
import type { Store } from '../store/store.ts';

export interface GroupLayer { index: number; diffBaseSha: string; headSha: string; changes: SymbolChange[]; changedPaths: string[] }

/** Multiset difference of two token lists: sorted `-tok` entries, then sorted `+tok` entries. '' if equal. */
export function editSignature(baseTokens: string[], headTokens: string[]): string {
  const counts = new Map<string, number>();
  for (const t of baseTokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  const added: string[] = [];
  for (const t of headTokens) {
    const n = counts.get(t) ?? 0;
    if (n > 0) counts.set(t, n - 1);
    else added.push(t);
  }
  const removed: string[] = [];
  for (const [t, n] of counts) for (let i = 0; i < n; i++) removed.push(t);
  const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...removed.sort(byCode).map((t) => `-${t}`), ...added.sort(byCode).map((t) => `+${t}`)].join(' ');
}

/**
 * Edit signature per modified symbol id. A symbol changed in several layers is measured from its first
 * layer's base to its last layer's head.
 */
export async function editSignatures(repo: Repo, store: Store, layers: GroupLayer[]): Promise<Map<string, string>> {
  const span = new Map<string, { first: GroupLayer; last: GroupLayer; change: SymbolChange }>();
  for (const layer of [...layers].sort((a, b) => a.index - b.index)) {
    for (const c of layer.changes) {
      if (c.kind !== 'modified') continue;
      const s = span.get(c.id);
      if (s) { s.last = layer; s.change = c; } else span.set(c.id, { first: layer, last: layer, change: c });
    }
  }

  const fileInfo = new Map<string, Map<string, { blobSha: string; lang: NonNullable<ReturnType<Store['getCommitFiles']>[number]['lang']> }>>();
  const filesOf = (sha: string) => {
    let m = fileInfo.get(sha);
    if (!m) {
      m = new Map();
      for (const f of store.getCommitFiles(sha)) if (f.lang && f.status === 'parsed') m.set(f.path, { blobSha: f.blobSha, lang: f.lang });
      fileInfo.set(sha, m);
    }
    return m;
  };
  const symbolsOf = new Map<string, ReturnType<typeof getSymbols>>();
  const find = (sha: string, path: string, id: string) => {
    const key = `${sha}\0${path}`;
    let syms = symbolsOf.get(key);
    if (!syms) { syms = getSymbols(store, sha, new Set([path])); symbolsOf.set(key, syms); }
    return syms.find((s) => s.id === id);
  };

  const wanted = new Set<string>();
  type Side = { sha: string; blobSha: string; lang: string; sym: NonNullable<ReturnType<typeof find>> };
  type Job = { id: string; base: Side; head: Side };
  const jobs: Job[] = [];
  for (const [id, s] of span) {
    const b = filesOf(s.first.diffBaseSha).get(s.change.basePath ?? s.change.path);
    const h = filesOf(s.last.headSha).get(s.change.path);
    const bs = find(s.first.diffBaseSha, s.change.basePath ?? s.change.path, s.change.baseId ?? id);
    const hs = find(s.last.headSha, s.change.path, id);
    if (!b || !h || !bs || !hs) continue;
    wanted.add(b.blobSha);
    wanted.add(h.blobSha);
    jobs.push({ id, base: { sha: s.first.diffBaseSha, blobSha: b.blobSha, lang: b.lang, sym: bs }, head: { sha: s.last.headSha, blobSha: h.blobSha, lang: h.lang, sym: hs } });
  }

  const sources = new Map<string, string>();
  for await (const blob of repo.readBlobs([...wanted])) sources.set(blob.sha, blob.content.toString('utf8'));

  // Parse each blob once and read every wanted symbol's tokens from that one parse.
  type Which = 'base' | 'head';
  const byBlob = new Map<string, { lang: string; syms: { sym: Side['sym']; job: number; side: Which }[] }>();
  jobs.forEach((j, job) => {
    for (const side of ['base', 'head'] as const) {
      const e = byBlob.get(j[side].blobSha) ?? { lang: j[side].lang, syms: [] };
      e.syms.push({ sym: j[side].sym, job, side });
      byBlob.set(j[side].blobSha, e);
    }
  });
  const tokens: { base?: string[]; head?: string[] }[] = jobs.map(() => ({}));
  for (const [blobSha, e] of byBlob) {
    const src = sources.get(blobSha);
    if (src === undefined) continue;
    const lang = await loadLanguage(e.lang as Parameters<typeof loadLanguage>[0]);
    const got = symbolTokensMany(lang, src, e.syms.map((x) => x.sym));
    e.syms.forEach((x, i) => { tokens[x.job]![x.side] = got[i]; });
  }

  const out = new Map<string, string>();
  jobs.forEach((j, i) => {
    const { base, head } = tokens[i]!;
    if (!base || !head) return;
    const sig = editSignature(base, head);
    if (sig !== '') out.set(j.id, sig);
  });
  return out;
}
