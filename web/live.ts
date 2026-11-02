import type { Annotation, AnnotationKind, Question } from './api.ts';

export interface LiveState { annotations: Annotation[]; questions: Question[]; selection: string[] | null; rev: number }
export const emptyLive: LiveState = { annotations: [], questions: [], selection: null, rev: 0 };

/** Kinds with one live value per target: a newer one replaces the older. */
const ONE_PER_TARGET = new Set<AnnotationKind>(['description', 'edge-label', 'group-title', 'step-title', 'narration']);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Pure reducer for SSE events. `rev` counts handled events, so panels can refetch when it changes. */
export function applyEvent(state: LiveState, ev: { event: string; data: unknown }): LiveState {
  const d = ev.data;
  if (ev.event === 'annotation' && isObj(d) && typeof d.id === 'number' && typeof d.target === 'string' && typeof d.kind === 'string') {
    const a = d as unknown as Annotation;
    const kept = state.annotations.filter((x) => x.id !== a.id && !(ONE_PER_TARGET.has(a.kind) && x.target === a.target && x.kind === a.kind));
    return { ...state, annotations: [...kept, a], rev: state.rev + 1 };
  }
  if (ev.event === 'question' && isObj(d) && typeof d.id === 'number') {
    const q = d as unknown as Question;
    return { ...state, questions: [...state.questions.filter((x) => x.id !== q.id), q], rev: state.rev + 1 };
  }
  if (ev.event === 'selection' && isObj(d) && Array.isArray(d.nodes)) {
    return { ...state, selection: d.nodes.filter((n): n is string => typeof n === 'string'), rev: state.rev + 1 };
  }
  return state;
}
