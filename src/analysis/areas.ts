import type { CommitGraph } from '../graph/load.ts';

export interface Area { id: string; dir: string; files: string[] }
export interface AreaEdge { src: string; dst: string; calls: number; references: number; imports: number }

export function buildAreas(paths: string[], opts: { maxFiles?: number; minFiles?: number } = {}): Area[] {
  const maxFiles = opts.maxFiles ?? 150;
  const minFiles = opts.minFiles ?? 5;
  const areas: Area[] = [];

  // `files` are all paths under `dir`; `dir` is '.' for the root.
  const split = (dir: string, files: string[]): void => {
    const prefix = dir === '.' ? '' : `${dir}/`;
    const bySub = new Map<string, string[]>();
    const own: string[] = [];
    for (const f of files) {
      const rest = f.slice(prefix.length);
      const i = rest.indexOf('/');
      if (i < 0) own.push(f);
      else {
        const sub = prefix + rest.slice(0, i);
        const list = bySub.get(sub);
        if (list) list.push(f);
        else bySub.set(sub, [f]);
      }
    }
    // A small root still splits one level when its subdirectories are big enough to be areas of their own.
    const splitRoot = dir === '.' && [...bySub.values()].some(f => f.length >= minFiles);
    if ((files.length <= maxFiles && !splitRoot) || bySub.size === 0) {
      areas.push({ id: `area:${dir}`, dir, files });
      return;
    }
    const rest = [...own];
    for (const [sub, subFiles] of bySub) {
      if (subFiles.length >= minFiles) split(sub, subFiles);
      else rest.push(...subFiles);
    }
    if (rest.length > 0) areas.push({ id: `area:${dir}`, dir, files: rest });
  };

  if (paths.length > 0) split('.', paths);
  return areas.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function areaOf(areas: Area[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of areas) for (const f of a.files) m.set(f, a.id);
  return m;
}

export function areaEdges(g: CommitGraph, fileArea: Map<string, string>): AreaEdge[] {
  const pathOf = (id: string): string | undefined =>
    id.startsWith('file:') ? id.slice(5) : id.startsWith('sym:') ? g.symbols.get(id)?.path : undefined;
  const acc = new Map<string, AreaEdge>();
  for (const edges of g.out.values()) {
    for (const e of edges) {
      if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'imports') continue;
      const sp = pathOf(e.src);
      const dp = pathOf(e.dst);
      const sa = sp === undefined ? undefined : fileArea.get(sp);
      const da = dp === undefined ? undefined : fileArea.get(dp);
      if (sa === undefined || da === undefined || sa === da) continue;
      const key = `${sa}\0${da}`;
      let ae = acc.get(key);
      if (!ae) acc.set(key, (ae = { src: sa, dst: da, calls: 0, references: 0, imports: 0 }));
      ae[e.kind]++;
    }
  }
  return [...acc.values()].sort((a, b) => (a.src < b.src ? -1 : a.src > b.src ? 1 : a.dst < b.dst ? -1 : a.dst > b.dst ? 1 : 0));
}
