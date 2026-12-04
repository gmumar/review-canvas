/**
 * One flow (story) the reviewer can pick: -1 is the "Also changed" tail. `key` names the flow in the seen set
 * (`flow:<entry id>`), so marking it reviewed lasts across reloads of the same head.
 */
export interface FlowRow { story: number; key: string; title: string; steps: number; lines: number; seen: number; reviewed: boolean; first: string; /** File of the entry point; empty for the tail. */ path: string }

/** The file path inside a node id like `sym:src/a.ts#name:function` or `file:src/a.ts`. */
export function pathOfId(id: string): string {
  const at = id.indexOf(':');
  const rest = at < 0 ? id : id.slice(at + 1);
  const hash = rest.indexOf('#');
  return hash < 0 ? rest : rest.slice(0, hash);
}

/** The opening line of a flow, or '' when it only repeats the title ("The flow starts at `X` (new)."). */
export function firstLine(first: string, title: string): string {
  const m = /^The flow starts at (.+?) \([a-z ]+\)\.$/.exec(first.replace(/`/g, ''));
  return m !== null && title.includes(m[1]!) ? '' : first;
}

/** The flows present in `steps`, biggest (by lines, then steps) first, with sizes, seen steps and the reviewed mark. */
export function flowsOf<S extends { story?: number; key: string; lines: number; text?: string }>(
  steps: S[], stories: { index: number; title: string; entry: string }[], seen: Set<string>,
): FlowRow[] {
  const rows = new Map<number, FlowRow>();
  for (const s of steps) {
    const k = s.story ?? -1;
    let r = rows.get(k);
    if (!r) {
      const key = k < 0 || !stories[k] ? `flow:${k < 0 ? 'also' : k}` : `flow:${stories[k]!.entry}`;
      r = { story: k, key, title: k < 0 ? 'Also changed' : stories[k]?.title ?? `Flow ${k + 1}`, steps: 0, lines: 0, seen: 0, reviewed: seen.has(key), first: s.text ?? '', path: k < 0 || !stories[k] ? '' : pathOfId(stories[k]!.entry) };
      rows.set(k, r);
    }
    r.steps++;
    r.lines += s.lines;
    if (seen.has(s.key)) r.seen++;
  }
  // Biggest first, since that is where the review time goes; the "Also changed" tail stays last.
  return [...rows.values()].sort((a, b) => Number(a.story < 0) - Number(b.story < 0) || b.lines - a.lines || b.steps - a.steps);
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
