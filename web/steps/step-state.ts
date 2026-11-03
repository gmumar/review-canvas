import type { StepDto } from '../api.ts';

export interface StepState { steps: StepDto[]; index: number }

export function stepLabel(s: StepState): string {
  return s.steps.length === 0 ? 'no steps' : `step ${s.index + 1} of ${s.steps.length}`;
}

/** Moves by `delta`, clamped to the first and last step. */
export function move(s: StepState, delta: number): StepState {
  const last = Math.max(0, s.steps.length - 1);
  return { ...s, index: Math.min(last, Math.max(0, s.index + delta)) };
}

export function stepFocus(step: StepDto): Set<string> {
  return new Set(step.items);
}

/** localStorage key for the "seen" ticks of one head commit. Plan 5 moves these to the store. */
export function seenKey(headSha: string): string {
  return `rc-seen:${headSha}`;
}
