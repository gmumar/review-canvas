import type { CommitGraph } from '../graph/load.ts';
import type { SpecItem } from '../spec/parse.ts';
import type { SpecLink } from '../spec/link.ts';
import type { ChangeGroup, ChangeItem } from './groups.ts';
import { flowOrder } from './steps.ts';
import type { ReviewStep } from './steps.ts';

export type ReadingOrder = 'steps' | 'spec' | 'tests-first' | 'by-pr';
export interface ReadingStep { id: string; layer: number; group: string; step: string; spec: string | null }

/** Suggested route through the stack's changes. Cosmetic groups are left out; each item appears once. */
export function readingPath(
  a: { items: SpecItem[]; links: SpecLink[]; groups: ChangeGroup[]; steps: ReviewStep[]; head: CommitGraph; entries: Set<string> },
  order: ReadingOrder,
): ReadingStep[] {
  const groups = a.groups.filter((g) => g.class !== 'cosmetic');
  const info = new Map<string, { item: ChangeItem; group: string }>();
  for (const g of groups) for (const it of g.items) if (!info.has(it.id)) info.set(it.id, { item: it, group: g.id });

  // First step holding each item (a split item keeps its first sub-step).
  const stepOf = new Map<string, string>();
  for (const s of a.steps) for (const id of s.items) if (!stepOf.has(id)) stepOf.set(id, s.id);

  const itemsOfPath = new Map<string, string[]>();
  for (const [id, { item }] of info) itemsOfPath.set(item.path, [...(itemsOfPath.get(item.path) ?? []), id]);

  // spec item -> linked targets; a `file:<p>` link also covers every changed item in that file
  const linked = new Map<string, Set<string>>();
  for (const l of a.links) {
    const set = linked.get(l.item) ?? new Set<string>();
    set.add(l.target);
    if (l.target.startsWith('file:')) for (const id of itemsOfPath.get(l.target.slice(5)) ?? []) set.add(id);
    linked.set(l.item, set);
  }
  const firstSpec = (id: string): string | null => a.items.find((s) => linked.get(s.id)?.has(id))?.id ?? null;

  const make = (id: string, spec: string | null): ReadingStep => {
    const { item, group } = info.get(id)!;
    return { id, layer: item.layers.length ? Math.min(...item.layers) : 0, group, step: stepOf.get(id) ?? '', spec };
  };
  const flow = (ids: string[]): string[] => flowOrder(ids, a.head, a.entries);
  /** Ids of `ids` arranged in group order, then flowOrder within each group. */
  const grouped = (ids: Set<string>): string[] =>
    groups.flatMap((g) => flow(g.items.map((i) => i.id).filter((id, n, arr) => ids.has(id) && arr.indexOf(id) === n)));

  const emitted = new Set<string>();
  const out: ReadingStep[] = [];
  const push = (id: string, spec: string | null): void => {
    if (emitted.has(id) || !info.has(id)) return;
    emitted.add(id);
    out.push(make(id, spec));
  };

  const specOrder = (): void => {
    for (const s of a.items) {
      const targets = linked.get(s.id);
      if (!targets) continue;
      const fresh = new Set([...targets].filter((t) => info.has(t) && !emitted.has(t)));
      for (const id of grouped(fresh)) push(id, s.id);
    }
    for (const id of grouped(new Set([...info.keys()].filter((i) => !emitted.has(i))))) push(id, null);
  };

  if (order === 'steps') {
    for (const s of a.steps) for (const id of s.items.filter((i) => info.has(i))) push(id, firstSpec(id)); // story order
    for (const id of grouped(new Set(info.keys()))) push(id, firstSpec(id)); // items no step covers
  } else if (order === 'spec') {
    specOrder();
  } else if (order === 'tests-first') {
    const tests = new Set(groups.filter((g) => g.class === 'tests').flatMap((g) => g.items.map((i) => i.id)));
    for (const id of grouped(tests)) push(id, firstSpec(id));
    specOrder();
  } else {
    const all = grouped(new Set(info.keys())).map((id) => make(id, firstSpec(id)));
    all.sort((x, y) => x.layer - y.layer); // stable: keeps group order, then flowOrder
    for (const r of all) { emitted.add(r.id); out.push(r); }
  }
  return out;
}
