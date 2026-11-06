export interface StepNav { index: number; total: number }

/** Step 1 of the given steps, or null when there are none. */
export function startNav(steps: { key: string }[]): StepNav | null {
  return steps.length === 0 ? null : { index: 0, total: steps.length };
}

/** Moves one step, clamped to the first and last. */
export function move(nav: StepNav, delta: 1 | -1): StepNav {
  return { ...nav, index: Math.min(nav.total - 1, Math.max(0, nav.index + delta)) };
}

/** Progress dots; more than `max` steps share dots, the current step's dot marks its bucket. */
export function dots(nav: StepNav, max = 12): ('done' | 'current' | 'todo')[] {
  const n = Math.min(nav.total, max);
  return Array.from({ length: n }, (_, b) => {
    const lo = Math.floor(b * nav.total / n);
    const hi = Math.floor((b + 1) * nav.total / n) - 1;
    return nav.index >= lo && nav.index <= hi ? 'current' : hi < nav.index ? 'done' : 'todo';
  });
}
