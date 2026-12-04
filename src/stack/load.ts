import type { Repo } from '../git/repo.ts';
import type { Store } from '../store/store.ts';
import type { PrMeta } from '../graph/types.ts';
import { getSymbols, indexCommit } from '../index/indexer.ts';
import { diffSymbols, type SymbolChange } from '../diff/symbols.ts';
import { defaultBase, detectStackFromAncestry, baseFor, resolveRef } from './ancestry.ts';
import { fetchOpenPrs, type GhRunner } from './github.ts';
import { resolveStack, type Stack, type StackLayer } from './resolve.ts';

const MAX_FETCH_BRANCHES = 50;

export interface StackReport {
  base: { branch: string; sha: string };
  /** No changes to review: the branch whose code is opened as it is, to explore. Null when there are changes. */
  explore: string | null;
  source: Stack['source'];
  notes: string[];
  layers: (Omit<StackLayer, 'pr'> & {
    pr: { number: number; title: string; url: string; body: string } | null;
    changes: SymbolChange[];
  })[];
}

export async function loadStack(
  repo: Repo,
  store: Store,
  opts: { top: string; base?: string; fetch: boolean; gh: GhRunner },
): Promise<StackReport> {
  const extraNotes: string[] = [];
  // With fetch off, gh is not run either (it asks GitHub): only PR data cached by an earlier run is used.
  let prs: PrMeta[] | null = opts.fetch ? await fetchOpenPrs(opts.gh) : null;
  if (prs !== null) {
    store.putPrCache(prs);
  } else {
    const cached = store.getPrCache();
    prs = cached.length > 0 ? cached : null;
    if (prs !== null) extraNotes.push(`PR data from cache (fetched ${store.getPrCacheTime()})`);
  }

  let fetched = false;
  const base = await baseFor(repo, opts.top, opts.base ?? (await defaultBase(repo)));

  if (opts.fetch && prs !== null) {
    const prHeads = [...new Set(prs.map(p => p.headRefName))].slice(0, MAX_FETCH_BRANCHES);
    const heads = [...prHeads];
    const baseName = base.replace(/^origin\//, '');
    if (await repo.refExists(`origin/${baseName}`)) heads.push(baseName);
    const existing = await repo.remoteHeads('origin', [...new Set(heads)]);
    if (existing === null) {
      extraNotes.push('fetch failed; using local branches');
    } else {
      if (!prHeads.some(h => existing.has(h))) extraNotes.push('no PR heads found on origin; using local branches');
      if (existing.size > 0) {
        if (await repo.fetch('origin', [...existing])) fetched = true;
        else extraNotes.push('fetch failed; using local branches');
      }
    }
  }

  // Reviewing a branch against its own origin copy: the top stays the local branch, even after a fetch.
  const refOpts = { preferRemote: fetched && base.replace(/^origin\//, '') !== opts.top.replace(/^origin\//, '') };
  const ancestry = await detectStackFromAncestry(repo, opts.top, base, refOpts);
  const stack = await resolveStack(repo, { top: opts.top, base, ancestry, prs, ...refOpts });
  if (fetched) {
    for (const l of stack.layers) {
      if (!(await repo.refExists(l.branch)) || !(await repo.refExists(`origin/${l.branch}`))) continue;
      if ((await repo.revParse(l.branch)) !== (await repo.revParse(`origin/${l.branch}`))) {
        extraNotes.push(`local ${l.branch} differs from origin; using origin`);
      }
    }
  }

  const shas = new Set([stack.baseSha, ...stack.layers.flatMap((l) => [l.headSha, l.diffBaseSha])]);
  for (const sha of shas) await indexCommit(repo, store, sha);

  const layers = stack.layers.map(({ pr, ...rest }) => {
    const changed = new Set(store.getChangedPaths(rest.diffBaseSha, rest.headSha));
    return {
      ...rest,
      pr: pr ? { number: pr.number, title: pr.title, url: pr.url, body: pr.body } : null,
      changes: diffSymbols(getSymbols(store, rest.diffBaseSha, changed), getSymbols(store, rest.headSha, changed)),
    };
  });

  const topName = opts.top.replace(/^origin\//, '');
  const baseName = stack.baseBranch.replace(/^origin\//, '');
  let explore: string | null = null;
  if (stack.layers.length === 0) {
    const same = (await repo.revParse(await resolveRef(repo, opts.top, refOpts))) === stack.baseSha;
    // Same commit as the base: open the top branch itself. Merged: its code is in the base now, so open that.
    explore = same ? topName : baseName;
    extraNotes.push(same ? `no changes between ${topName} and ${stack.baseBranch}: exploring ${topName} as it is` : `top branch ${topName} is already merged into ${baseName}`);
  }

  return {
    base: { branch: stack.baseBranch, sha: stack.baseSha },
    explore,
    source: stack.source,
    notes: [...stack.notes, ...extraNotes],
    layers,
  };
}
