/**
 * One flow (story) the reviewer can pick: -1 is the "Also changed" tail. `key` names the flow in the seen set
 * (`flow:<entry id>`), so marking it reviewed lasts across reloads of the same head.
 */
export interface FlowRow { story: number; key: string; title: string; steps: number; lines: number; seen: number; reviewed: boolean; first: string }

/** The flows present in `steps`, shortest (by lines) first, with sizes, seen steps and the reviewed mark. */
export function flowsOf<S extends { story?: number; key: string; lines: number; text?: string }>(
  steps: S[], stories: { index: number; title: string; entry: string }[], seen: Set<string>,
): FlowRow[] {
  const rows = new Map<number, FlowRow>();
  for (const s of steps) {
    const k = s.story ?? -1;
    let r = rows.get(k);
    if (!r) {
      const key = k < 0 || !stories[k] ? `flow:${k < 0 ? 'also' : k}` : `flow:${stories[k]!.entry}`;
      r = { story: k, key, title: k < 0 ? 'Also changed' : stories[k]?.title ?? `Flow ${k + 1}`, steps: 0, lines: 0, seen: 0, reviewed: seen.has(key), first: s.text ?? '' };
      rows.set(k, r);
    }
    r.steps++;
    r.lines += s.lines;
    if (seen.has(s.key)) r.seen++;
  }
  // Shortest first, so quick flows get done early; the "Also changed" tail stays last.
  return [...rows.values()].sort((a, b) => Number(a.story < 0) - Number(b.story < 0) || a.lines - b.lines);
}

/** The steps of one flow, or all of them when `flow` is null. */
export function inFlow<S extends { story?: number }>(steps: S[], flow: number | null): S[] {
  return flow === null ? steps : steps.filter((s) => (s.story ?? -1) === flow);
}

/** The first flow after `flow` not yet marked reviewed, preferring one with unseen steps; null when none is left. */
export function nextFlow(rows: FlowRow[], flow: number | null): number | null {
  const at = rows.findIndex((r) => r.story === flow);
  const open = rows.slice(at + 1).filter((r) => !r.reviewed);
  return (open.find((r) => r.seen < r.steps) ?? open[0])?.story ?? null;
}
