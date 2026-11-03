import type { LayersParam, StepDto } from '../api.ts';

export function stepFocus(step: StepDto): Set<string> {
  return new Set(step.items);
}

/** localStorage key for the "seen" ticks of one head commit. Plan 5 moves these to the store. */
export function seenKey(headSha: string): string {
  return `rc-seen:${headSha}`;
}

export function readSeen(headSha: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(seenKey(headSha)) ?? '[]') as string[]); } catch { return new Set(); }
}
export function writeSeen(headSha: string, seen: Set<string>): void {
  try { localStorage.setItem(seenKey(headSha), JSON.stringify([...seen])); } catch { /* storage unavailable: ticks last for this session only */ }
}

/**
 * The steps in the current layer view: a step is in view when any of its items is in a selected layer.
 * The whole stack shows every step. `layersOf` maps an item id to the layers that changed it.
 */
export function stepsInView<S extends { items: string[] }>(steps: S[], layersOf: Map<string, number[]>, layers: LayersParam): S[] {
  if (layers === 'stack') return steps;
  const n = Number(layers.slice(layers.indexOf(':') + 1));
  const selected = layers.startsWith('one:') ? (l: number) => l === n : (l: number) => l <= n;
  return steps.filter((s) => s.items.some((id) => layersOf.get(id)?.some(selected)));
}

/** Steps sorted by where a reading order first reaches them; steps it never reaches go last. */
export function orderSteps<S extends { id: string }>(steps: S[], reading: { step: string }[] | null): S[] {
  if (reading === null) return steps;
  const rank = new Map<string, number>();
  for (const r of reading) if (!rank.has(r.step)) rank.set(r.step, rank.size);
  return [...steps].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
}
