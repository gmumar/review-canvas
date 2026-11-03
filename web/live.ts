import type { Annotation } from './api.ts';

/**
 * `annotations`: the active annotations seen since the page opened, kept in step with the store's rules.
 * `selection`: the latest reviewer selection. `viewRev`: bumped only by annotation events, for refetching.
 */
export interface LiveState { annotations: Annotation[]; selection: string[] | null; viewRev: number }
export const emptyLive: LiveState = { annotations: [], selection: null, viewRev: 0 };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const itemOf = (a: Annotation): unknown => a.data?.item ?? null;

/**
 * Pure reducer for SSE events. A row with a known id is replaced in place (accept/reject changes).
 * A new row supersedes older active rows of the same kind and target (spec-link: and the same data.item),
 * as src/annotations/store.ts does.
 */
export function applyEvent(state: LiveState, ev: { event: string; data: unknown }): LiveState {
  const d = ev.data;
  if (ev.event === 'annotation' && isObj(d) && typeof d.id === 'number' && typeof d.target === 'string' && typeof d.kind === 'string') {
    const a = d as unknown as Annotation;
    const known = state.annotations.some((x) => x.id === a.id);
    const annotations = known
      ? state.annotations.map((x) => (x.id === a.id ? a : x))
      : [...state.annotations.filter((x) => !(x.status === 'active' && x.kind === a.kind && x.target === a.target
          && (a.kind !== 'spec-link' || itemOf(x) === itemOf(a)))), a];
    return { ...state, annotations, viewRev: state.viewRev + 1 };
  }
  if (ev.event === 'selection' && isObj(d) && Array.isArray(d.nodes)) {
    return { ...state, selection: d.nodes.filter((n): n is string => typeof n === 'string') };
  }
  return state;
}
