import type { Part } from '../../src/view/screen.ts';

/** What the detail drawer shows: a node, and the part of it to open the diff at. */
export interface Detail { id: string; title: string; tag?: string; range?: { startLine: number; endLine: number } }

/** Which part of a function the step belongs to: its index, or -1 when none (or no step is on). */
export function currentPart(parts: Part[], stepId: string | null | undefined): number {
  return stepId == null ? -1 : parts.findIndex((p) => p.stepId === stepId);
}

/** The drawer for one part (`number` is its 1-based position among the parts). */
export function partDetail(focus: { id: string; label: string }, part: Part, number: number): Detail {
  return { id: focus.id, title: part.title ?? focus.label, tag: String(number), ...(part.range ? { range: { startLine: part.range.start, endLine: part.range.end } } : {}) };
}

/** The drawer to open when a step lands on a function: its part, when the step is a line range of the function. */
export function stepDetail(focus: { id: string; label: string }, parts: Part[], stepId: string | null | undefined): Detail | null {
  const i = currentPart(parts, stepId);
  const part = parts[i];
  return part?.range ? partDetail(focus, part, i + 1) : null;
}
