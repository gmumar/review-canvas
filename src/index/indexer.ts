import type { CommitFile, FileFacts, GraphSymbol, LanguageId } from '../graph/types.ts';
import type { Repo } from '../git/repo.ts';
import type { Store } from '../store/store.ts';
import { languageForPath, loadLanguage } from '../lang/registry.ts';
import { extractFile } from './extract.ts';
import { symbolId } from './ids.ts';
import { resolveGraph, type ResolveInput } from './resolve.ts';
import { skipReason } from './skip.ts';

export type IndexResult = {
  commit: string; files: number; parsed: number; reused: number; skipped: number;
  unsupported: number; failed: number; symbols: number; edges: number;
};

export function getSymbols(store: Store, commit: string): GraphSymbol[] {
  const out: GraphSymbol[] = [];
  for (const f of store.getCommitFiles(commit)) {
    if (f.status !== 'parsed') continue;
    const facts = store.getBlobFacts(f.blobSha, f.lang);
    if (!facts) continue;
    for (const s of facts.symbols) out.push({ ...s, id: symbolId(f.path, s), path: f.path });
  }
  return out;
}

export async function indexCommit(repo: Repo, store: Store, rev: string): Promise<IndexResult> {
  const commit = await repo.revParse(rev);
  const result: IndexResult = {
    commit, files: 0, parsed: 0, reused: 0, skipped: 0, unsupported: 0, failed: 0, symbols: 0, edges: 0,
  };

  if (store.hasCommit(commit)) {
    for (const f of store.getCommitFiles(commit)) {
      result.files++;
      if (f.status === 'skipped') result.skipped++;
      else if (f.status === 'unsupported') result.unsupported++;
      else if (f.status === 'failed') result.failed++;
      else result.reused++;
    }
    result.symbols = getSymbols(store, commit).length;
    result.edges = store.getEdges(commit).length;
    return result;
  }

  const tree = await repo.listTree(commit);
  result.files = tree.length;
  const files: CommitFile[] = [];
  const inputs: ResolveInput[] = [];
  const pending: { path: string; blobSha: string; lang: LanguageId }[] = [];

  for (const e of tree) {
    const lang = languageForPath(e.path);
    if (skipReason(e.path, e.size) !== null) {
      files.push({ path: e.path, blobSha: e.blobSha, lang, status: 'skipped' });
      result.skipped++;
    } else if (lang === null) {
      files.push({ path: e.path, blobSha: e.blobSha, lang: null, status: 'unsupported' });
      result.unsupported++;
    } else if (store.hasBlob(e.blobSha, lang)) {
      const facts = store.getBlobFacts(e.blobSha, lang);
      if (facts) {
        files.push({ path: e.path, blobSha: e.blobSha, lang, status: 'parsed' });
        inputs.push({ path: e.path, lang, facts });
        result.reused++;
      } else {
        files.push({ path: e.path, blobSha: e.blobSha, lang, status: 'failed' });
        result.failed++;
      }
    } else {
      pending.push({ path: e.path, blobSha: e.blobSha, lang });
    }
  }

  // Parse new blobs; the same blob may appear at several paths.
  const bySha = new Map<string, typeof pending>();
  for (const p of pending) bySha.set(p.blobSha, [...(bySha.get(p.blobSha) ?? []), p]);
  const parsedBlobs = new Map<string, FileFacts | null>();
  const newBlobs: { sha: string; lang: LanguageId; facts: FileFacts | null }[] = [];
  if (bySha.size > 0) {
    for await (const { sha, content } of repo.readBlobs([...bySha.keys()])) {
      for (const p of bySha.get(sha) ?? []) {
        if (skipReason(p.path, content.length, content) !== null) {
          files.push({ path: p.path, blobSha: sha, lang: p.lang, status: 'skipped' });
          result.skipped++;
          continue;
        }
        let facts: FileFacts | null;
        if (parsedBlobs.has(sha)) facts = parsedBlobs.get(sha)!;
        else {
          const loaded = await loadLanguage(p.lang); // load errors propagate, never cached
          try {
            facts = extractFile(loaded, content.toString('utf8'));
          } catch {
            facts = null;
          }
          parsedBlobs.set(sha, facts);
          newBlobs.push({ sha, lang: p.lang, facts });
        }
        if (facts) {
          files.push({ path: p.path, blobSha: sha, lang: p.lang, status: 'parsed' });
          inputs.push({ path: p.path, lang: p.lang, facts });
          result.parsed++;
        } else {
          files.push({ path: p.path, blobSha: sha, lang: p.lang, status: 'failed' });
          result.failed++;
        }
      }
    }
  }

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  inputs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const { edges, unresolved } = resolveGraph(inputs);
  // One transaction; the commit marker is written last so a crash never leaves an empty indexed commit.
  store.transaction(() => {
    for (const b of newBlobs) store.putBlob(b.sha, b.lang, b.facts, b.facts ? 'parsed' : 'failed');
    store.replaceGraph(commit, edges, unresolved);
    store.putCommit(commit, files);
  });
  result.symbols = inputs.reduce((n, f) => n + (f.facts?.symbols.length ?? 0), 0);
  result.edges = edges.length;
  return result;
}
