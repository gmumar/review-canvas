export interface Pill { text: string; title?: string }

const label = (run: number[]): string =>
  run.length === 1 ? `PR ${run[0]! + 1}` : `PR ${run[0]! + 1}–${run[run.length - 1]! + 1}`;

/** Sorted layer indices split into runs of consecutive numbers. */
function runsOf(layers: number[]): number[][] {
  const sorted = [...new Set(layers)].sort((a, b) => a - b);
  const out: number[][] = [];
  for (const l of sorted) {
    const last = out[out.length - 1];
    if (last && last[last.length - 1] === l - 1) last.push(l); else out.push([l]);
  }
  return out;
}

/** At most `max` PR pills (0-based layers in, 1-based PR numbers out). Consecutive PRs merge into `PR a–b`; PRs beyond `max` pills become `+N`, whose title lists them. */
export function compactPrs(layers: number[], max = 3): Pill[] {
  const runs = runsOf(layers);
  if (runs.length <= max) return runs.map((r) => ({ text: label(r) }));
  const rest = runs.slice(max);
  return [
    ...runs.slice(0, max).map((r) => ({ text: label(r) })),
    { text: `+${rest.reduce((n, r) => n + r.length, 0)}`, title: rest.map(label).join(', ') },
  ];
}
