import { createHash } from 'node:crypto';
import { buildAreas, type Area } from '../analysis/areas.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { Annotation } from './store.ts';

const areaCache = new WeakMap<CommitGraph, Map<string, Area>>();
function areasOf(g: CommitGraph): Map<string, Area> {
  let m = areaCache.get(g);
  if (!m) {
    m = new Map(buildAreas(g.files.map((f) => f.path)).map((a) => [a.id, a]));
    areaCache.set(g, m);
  }
  return m;
}

function hashFiles(files: { path: string; blobSha: string }[]): string | null {
  if (files.length === 0) return null;
  const pairs = files.map((f) => `${f.path}:${f.blobSha}`).sort();
  return createHash('sha1').update(pairs.join('\n')).digest('hex');
}

/** Hash of the code a target stands for; null when the target is not in the graph. */
export function contentHash(g: CommitGraph, target: string): string | null {
  if (target.startsWith('sym:')) return g.symbols.get(target)?.textHash ?? null;
  if (target.startsWith('file:')) {
    const path = target.slice(5);
    return g.files.find((f) => f.path === path)?.blobSha ?? null;
  }
  if (target.startsWith('dir:')) {
    const dir = target.slice(4).replace(/\/$/, '');
    const prefix = dir === '' || dir === '.' ? '' : `${dir}/`;
    return hashFiles(g.files.filter((f) => f.path.startsWith(prefix)));
  }
  if (target.startsWith('area:')) {
    // Only the area's own files: sub-areas are separate areas with their own hashes.
    const area = areasOf(g).get(target);
    const own = new Set(area?.files);
    return area ? hashFiles(g.files.filter((f) => own.has(f.path))) : null;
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
