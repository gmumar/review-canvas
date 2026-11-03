import type { SpecViewDto } from '../api.ts';
import type { SpecItem } from '../../src/spec/parse.ts';

/** Items in document order, each with its nesting depth (parent chain length). */
export function specTree(items: SpecItem[]): { id: string; depth: number; item: SpecItem }[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  return items.map((item) => {
    let depth = 0;
    const seen = new Set<string>([item.id]);
    for (let p = item.parent; p !== null && byId.has(p) && !seen.has(p); p = byId.get(p)!.parent) { depth++; seen.add(p); }
    return { id: item.id, depth, item };
  });
}

/** Link targets of an item and of all its descendants. */
export function linkedNodes(spec: SpecViewDto, itemId: string): Set<string> {
  if (!('items' in spec)) return new Set();
  const children = new Map<string, string[]>();
  for (const i of spec.items) if (i.parent !== null) children.set(i.parent, [...(children.get(i.parent) ?? []), i.id]);
  const ids = new Set<string>();
  const stack = [itemId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return new Set(spec.links.filter((l) => ids.has(l.item)).map((l) => l.target));
}

/** Spec items directly linked to a node. */
export function itemsForNode(spec: SpecViewDto, nodeId: string): string[] {
  if (!('items' in spec)) return [];
  return [...new Set(spec.links.filter((l) => l.target === nodeId).map((l) => l.item))];
}
