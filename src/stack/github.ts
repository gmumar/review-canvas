import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PrMeta } from '../graph/types.ts';

const run = promisify(execFile);

export type GhRunner = (args: string[]) => Promise<string>;

/** Runs `gh` (path from REVIEW_CANVAS_GH, default "gh") with cwd = repoDir. */
export function defaultGh(repoDir: string): GhRunner {
  return async args => {
    const bin = process.env.REVIEW_CANVAS_GH || 'gh';
    const { stdout } = await run(bin, args, {
      cwd: repoDir,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return stdout;
  };
}

export async function fetchOpenPrs(gh: GhRunner): Promise<PrMeta[] | null> {
  try {
    const out = await gh([
      'pr', 'list', '--state', 'open', '--limit', '200',
      '--json', 'number,title,body,url,headRefName,baseRefName,isCrossRepository',
    ]);
    const data: unknown = JSON.parse(out);
    if (!Array.isArray(data)) return null;
    return data
      .filter((p: PrMeta & { isCrossRepository?: boolean }) => !p.isCrossRepository)
      .map((p: PrMeta) => ({
      number: p.number, title: p.title ?? '', body: p.body ?? '', url: p.url ?? '',
      headRefName: p.headRefName, baseRefName: p.baseRefName,
    }));
  } catch {
    return null;
  }
}

/** Follows baseRefName from `top` down to `base`. Bottom first. */
export function githubChain(prs: PrMeta[], top: string, base: string): PrMeta[] {
  const chain: PrMeta[] = [];
  const seen = new Set<string>();
  const baseName = base.replace(/^origin\//, '');
  let cur = top.replace(/^origin\//, '');
  while (cur !== baseName && !seen.has(cur)) {
    seen.add(cur);
    const pr = prs.find(p => p.headRefName === cur);
    if (!pr) break;
    chain.push(pr);
    cur = pr.baseRefName.replace(/^origin\//, '');
  }
  return chain.reverse();
}
