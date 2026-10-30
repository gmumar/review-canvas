import type { PrMeta } from '../graph/types.ts';
import type { Repo } from '../git/repo.ts';
import { resolveRef, type AncestryLayer, type RefOptions } from './ancestry.ts';
import { githubChain } from './github.ts';

export type CommentMode = 'stacked' | 'against-base' | 'unknown';

export interface StackLayer {
  index: number; branch: string; headSha: string; parentBranch: string;
  diffBaseSha: string; commits: string[]; pr: PrMeta | null; commentMode: CommentMode;
}

export interface Stack {
  baseBranch: string; baseSha: string; source: 'github' | 'ancestry';
  layers: StackLayer[]; notes: string[];
}

const stripOrigin = (name: string): string => name.replace(/^origin\//, '');

interface Slot { branch: string; headSha: string; commits: string[]; pr: PrMeta | null }

export async function resolveStack(
  repo: Repo,
  a: { top: string; base: string; ancestry: AncestryLayer[]; prs: PrMeta[] | null } & RefOptions,
): Promise<Stack> {
  const notes: string[] = [];
  const refOpts: RefOptions = { preferRemote: a.preferRemote };
  const baseName = stripOrigin(a.base);
  const baseSha = await repo.revParse(await resolveRef(repo, a.base, refOpts));
  const prFor = (branch: string): PrMeta | null =>
    a.prs?.find(p => p.headRefName === branch) ?? null;

  let source: Stack['source'] = 'ancestry';
  let slots: Slot[] = a.ancestry.map(l => ({ ...l, pr: prFor(l.branch) }));

  if (a.prs === null) {
    notes.push('GitHub not reachable; stack from git history');
  } else {
    const chain = githubChain(a.prs, a.top, baseName);
    // A partial chain (bottom PR not targeting the base) is worse than git history.
    if (chain.length >= 2 && stripOrigin(chain[0].baseRefName) === baseName) {
      source = 'github';
      const byBranch = new Map(a.ancestry.map(l => [l.branch, l]));
      slots = [];
      for (const pr of chain) {
        const known = byBranch.get(pr.headRefName);
        const headSha = known?.headSha ?? (await repo.revParse(await resolveRef(repo, pr.headRefName, refOpts)));
        slots.push({ branch: pr.headRefName, headSha, commits: known?.commits ?? [], pr });
      }
      const same = slots.length === a.ancestry.length && slots.every((s, i) => s.branch === a.ancestry[i].branch);
      if (!same) notes.push('GitHub base order differs from git history; using GitHub');
    }
  }

  const layers: StackLayer[] = [];
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    const parentBranch = i === 0 ? a.base : slots[i - 1].branch;
    const parentSha = i === 0 ? baseSha : slots[i - 1].headSha;
    const commentMode: CommentMode = !s.pr ? 'unknown' : stripOrigin(s.pr.baseRefName) === stripOrigin(parentBranch) ? 'stacked' : 'against-base';
    layers.push({
      index: i, branch: s.branch, headSha: s.headSha, parentBranch,
      diffBaseSha: await repo.mergeBase(s.headSha, parentSha),
      commits: s.commits, pr: s.pr, commentMode,
    });
  }
  return { baseBranch: a.base, baseSha, source, layers, notes };
}
