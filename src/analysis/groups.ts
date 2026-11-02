import { isCollapsed as pathCollapsed, type Config } from '../config/config.ts';
import type { ChangeKind } from '../diff/symbols.ts';
import { idMapFrom } from '../flow/compare.ts';
import type { CommitGraph } from '../graph/load.ts';
import { isTestPath, isTestSymbol } from './tests.ts';
import type { GroupLayer } from './mechanical.ts';

export interface ChangeItem { id: string; layers: number[]; kind: ChangeKind | 'file'; path: string; name: string }
export type GroupClass = 'behaviour' | 'rename-move' | 'wiring' | 'tests' | 'cosmetic';
export interface ChangeGroup { id: string; class: GroupClass; items: ChangeItem[]; mechanical?: { count: number; removed: string[]; added: string[] } }

const CLASS_ORDER: GroupClass[] = ['behaviour', 'rename-move', 'wiring', 'tests', 'cosmetic'];
const TYPE_KINDS = new Set(['class', 'interface', 'type']);

export function changeGroups(a: {
  layers: GroupLayer[]; head: CommitGraph; base: CommitGraph; signatures: Map<string, string>; cfg: Config;
}): { groups: ChangeGroup[]; collapsed: string[] } {
  const { cfg } = a;
  const isCollapsed = (p: string): boolean => pathCollapsed(p, cfg);
  const collapsed = new Set<string>();
  const items = new Map<string, ChangeItem>();
  const addLayer = (item: ChangeItem, layer: number): void => {
    const prev = items.get(item.id);
    if (!prev) items.set(item.id, item);
    else if (!prev.layers.includes(layer)) prev.layers.push(layer);
  };

  const layers = [...a.layers].sort((x, y) => x.index - y.index);
  for (const layer of layers) {
    const touched = new Set<string>();
    for (const c of layer.changes) {
      touched.add(c.path);
      if (c.basePath) touched.add(c.basePath);
      if (isCollapsed(c.path)) { collapsed.add(c.path); continue; }
      addLayer({ id: c.id, layers: [layer.index], kind: c.kind, path: c.path, name: c.name }, layer.index);
    }
    for (const p of layer.changedPaths) {
      if (isCollapsed(p)) { collapsed.add(p); continue; }
      if (touched.has(p)) continue;
      addLayer({ id: `file:${p}`, layers: [layer.index], kind: 'file', path: p, name: p }, layer.index);
    }
  }
  for (const it of items.values()) it.layers.sort((x, y) => x - y);

  // Mechanical edits: the same token edit repeated.
  const bySig = new Map<string, ChangeItem[]>();
  for (const it of items.values()) {
    const sig = it.kind === 'modified' ? a.signatures.get(it.id) : undefined;
    if (!sig) continue;
    const list = bySig.get(sig);
    if (list) list.push(it);
    else bySig.set(sig, [it]);
  }
  const groups: Omit<ChangeGroup, 'id'>[] = [];
  for (const [sig, list] of bySig) {
    if (list.length < cfg.mechanicalMin) continue;
    const toks = sig.split(' ');
    groups.push({
      class: 'rename-move',
      items: list,
      mechanical: {
        count: list.length,
        removed: toks.filter((t) => t.startsWith('-')).map((t) => t.slice(1)),
        added: toks.filter((t) => t.startsWith('+')).map((t) => t.slice(1)),
      },
    });
    for (const it of list) items.delete(it.id);
  }

  // Format-only and comment-only edits never join behaviour groups: they share one cosmetic group.
  const cosmetic: ChangeItem[] = [];
  for (const it of [...items.values()]) {
    if (it.kind === 'format-only' || it.kind === 'comment-only') { cosmetic.push(it); items.delete(it.id); }
  }
  if (cosmetic.length > 0) groups.push({ class: 'cosmetic', items: cosmetic });

  // Connect the rest.
  const ids = [...items.keys()];
  const parent = new Map<string, string>(ids.map((i) => [i, i]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(x) !== r) { const n = parent.get(x)!; parent.set(x, r); x = n; }
    return r;
  };
  const testItem = new Map<string, boolean>();
  for (const it of items.values()) {
    const sym = a.head.symbols.get(it.id) ?? a.base.symbols.get(it.id);
    testItem.set(it.id, it.kind === 'file' ? isTestPath(it.path, cfg) : isTestPath(it.path, cfg) || (sym ? isTestSymbol(sym, cfg) : false));
  }
  const union = (x: string, y: string): void => {
    if (!items.has(x) || !items.has(y) || x === y || testItem.get(x) !== testItem.get(y)) return;
    parent.set(find(x), find(y));
  };

  const idMap = idMapFrom(layers.flatMap((l) => l.changes));
  const sources: { g: CommitGraph; map: (id: string) => string }[] = [
    { g: a.head, map: (id) => id },
    { g: a.base, map: (id) => idMap.get(id) ?? id },
  ];
  const typeUsers = new Map<string, string[]>();
  for (const { g, map } of sources) {
    for (const edges of g.out.values()) {
      for (const e of edges) {
        if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'contains') continue;
        const src = map(e.src);
        const dst = map(e.dst);
        union(src, dst);
        if (e.kind === 'references' && items.has(src) && TYPE_KINDS.has(g.symbols.get(e.dst)?.kind ?? '')) {
          const list = typeUsers.get(dst);
          if (list) list.push(src);
          else typeUsers.set(dst, [src]);
        }
      }
    }
  }
  // Test and non-test users never mix (see `union`), so anchor each part separately.
  for (const users of typeUsers.values()) {
    for (const part of [users.filter((u) => testItem.get(u)), users.filter((u) => !testItem.get(u))]) {
      for (const u of part) union(part[0], u);
    }
  }

  const comps = new Map<string, ChangeItem[]>();
  for (const it of items.values()) {
    const r = find(it.id);
    const list = comps.get(r);
    if (list) list.push(it);
    else comps.set(r, [it]);
  }
  for (const list of comps.values()) groups.push({ class: classify(list, testItem), items: list });

  const firstPath = (g: Omit<ChangeGroup, 'id'>): string => g.items.map((i) => i.path).sort()[0];
  const cmp = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  for (const g of groups) g.items.sort((p, q) => cmp(p.path, q.path) || cmp(p.id, q.id));
  groups.sort(
    (x, y) =>
      CLASS_ORDER.indexOf(x.class) - CLASS_ORDER.indexOf(y.class) ||
      y.items.length - x.items.length ||
      cmp(firstPath(x), firstPath(y)) ||
      cmp(x.items[0].id, y.items[0].id),
  );
  return { groups: groups.map((g, i) => ({ id: `g${i + 1}`, ...g })), collapsed: [...collapsed].sort() };
}

function classify(list: ChangeItem[], testItem: Map<string, boolean>): GroupClass {
  if (list.every((i) => i.kind === 'moved' || i.kind === 'renamed')) return 'rename-move';
  if (list.every((i) => testItem.get(i.id))) return 'tests';
  if (list.every((i) => i.kind === 'file')) return 'wiring';
  return 'behaviour';
}
