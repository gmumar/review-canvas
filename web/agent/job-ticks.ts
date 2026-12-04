import type { JobKind } from '../api.ts';

/** The fixed job order, as on the server (src/agent/jobs.ts; not imported, to keep server code out of the bundle). */
const JOB_KINDS: readonly JobKind[] = ['describe', 'titles', 'spec', 'gaps', 'questions', 'describeAll'];

const KEY = 'rc-agent-jobs';

/** The ticked jobs remembered in this browser; unknown kinds are dropped, a broken store gives none. */
export function readTicks(): JobKind[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? JOB_KINDS.filter((k) => v.includes(k)) : [];
  } catch { return []; }
}

export function writeTicks(ticks: JobKind[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(ticks)); } catch { /* not remembered */ }
}

/** Adds the kind, or removes it when present. Result is in the fixed job order. */
export function toggle(ticks: JobKind[], kind: JobKind): JobKind[] {
  return JOB_KINDS.filter((k) => (k === kind ? !ticks.includes(k) : ticks.includes(k)));
}
