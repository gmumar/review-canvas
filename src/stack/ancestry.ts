import type { Repo } from '../git/repo.ts';

export interface AncestryLayer { branch: string; headSha: string; commits: string[] }

const stripOrigin = (name: string): string => name.replace(/^origin\//, '');

export interface RefOptions { preferRemote?: boolean }

export async function resolveRef(repo: Repo, branch: string, opts?: RefOptions): Promise<string> {
  if (opts?.preferRemote && !branch.startsWith('origin/') && (await repo.refExists(`origin/${branch}`))) {
    return `origin/${branch}`;
  }
  if (await repo.refExists(branch)) return branch;
  if (await repo.refExists(`origin/${branch}`)) return `origin/${branch}`;
  const local = (await repo.listRefs().catch(() => [])).filter((r) => !r.remote).map((r) => r.name);
  // The checked-out branch of a repo with no commits yet: the name exists, but there is no code to open.
  if (local.length === 0 && (await repo.currentBranch().catch(() => null)) === stripOrigin(branch)) {
    throw new Error(`${stripOrigin(branch)} has no commits yet, so there is no code to open: commit something first, then run again`);
  }
  const some = local.slice(0, 8).join(', ');
  throw new Error(`branch not found: ${branch}${local.length > 0 ? ` (branches here: ${some}${local.length > 8 ? `, and ${local.length - 8} more` : ''})` : ''}`);
}

/** A base with the top branch's own name means its pushed copy, `origin/<name>` (review what is not pushed yet). */
export async function baseFor(repo: Repo, top: string, base: string): Promise<string> {
  const name = stripOrigin(base);
  return name === stripOrigin(top) && !base.startsWith('origin/') && (await repo.refExists(`origin/${name}`)) ? `origin/${name}` : base;
}

export async function defaultBase(repo: Repo): Promise<string> {
  for (const name of ['main', 'master']) {
    if ((await repo.refExists(name)) || (await repo.refExists(`origin/${name}`))) return name;
  }
  throw new Error('no base branch found; pass --base');
}

export async function detectStackFromAncestry(
  repo: Repo, top: string, base: string, opts?: RefOptions,
): Promise<AncestryLayer[]> {
  const topName = stripOrigin(top);
  const baseName = stripOrigin(base);
  const topRef = await resolveRef(repo, top, opts);
  const baseRef = await resolveRef(repo, base, opts);
  // Same commit: nothing changed, so there are no layers (the code is opened as it is, to explore).
  if ((await repo.revParse(topRef)) === (await repo.revParse(baseRef))) return [];

  const mb = await repo.mergeBase(topRef, baseRef);
  const chain = await repo.firstParentRange(mb, topRef);

  const tips = new Map<string, Set<string>>();
  for (const ref of await repo.listRefs()) {
    const name = stripOrigin(ref.name);
    if (name === baseName || name === 'HEAD') continue;
    let set = tips.get(ref.sha);
    if (!set) tips.set(ref.sha, (set = new Set()));
    set.add(name);
  }

  const layers: AncestryLayer[] = [];
  let pending: string[] = [];
  chain.forEach((sha, i) => {
    pending.push(sha);
    const names = tips.get(sha);
    const last = i === chain.length - 1;
    if (!names && !last) return;
    const branch = last ? topName : names!.has(topName) ? topName : [...names!].sort()[0];
    layers.push({ branch, headSha: sha, commits: pending });
    pending = [];
  });
  return layers;
}
