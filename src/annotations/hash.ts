import { createHash } from 'node:crypto';
import type { CommitGraph } from '../graph/load.ts';
import type { Annotation } from './store.ts';

/** Hash of the code a target stands for; null when the target is not in the graph. */
export function contentHash(g: CommitGraph, target: string): string | null {
  if (target.startsWith('sym:')) return g.symbols.get(target)?.textHash ?? null;
  if (target.startsWith('file:')) {
    const path = target.slice(5);
    return g.files.find((f) => f.path === path)?.blobSha ?? null;
  }
  if (target.startsWith('area:')) {
    const dir = target.slice(5);
    const prefix = dir === '.' ? '' : `${dir}/`;
    const pairs = g.files.filter((f) => f.path.startsWith(prefix)).map((f) => `${f.path}:${f.blobSha}`).sort();
    if (pairs.length === 0) return null;
    return createHash('sha1').update(pairs.join('\n')).digest('hex');
  }
  if (target.startsWith('edge:')) {
    const i = target.indexOf('->');
    return i < 0 ? null : contentHash(g, target.slice(5, i));
  }
  // These keys already encode their content.
  for (const p of ['group:', 'step:', 'gap:', 'question:', 'spec:']) if (target.startsWith(p)) return target;
  return null;
}

/** An annotation is stale when its target is gone or its code changed since it was written. */
export function isStale(g: CommitGraph, a: Pick<Annotation, 'target' | 'contentHash'>): boolean {
  return contentHash(g, a.target) !== a.contentHash;
}
