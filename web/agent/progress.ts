import type { SseEvent } from '../events.ts';
import type { AgentState } from '../api.ts';

type Req = AgentState['queued'][number];

const covers = (r: Req, question: number): boolean =>
  ('questions' in r && r.questions.includes(question)) || ('jobs' in r && r.jobs.includes('questions'));

/** Whether the agent is answering a question now, has it queued, or neither. */
export function questionProgress(state: AgentState | null, question: number): 'answering' | 'queued' | null {
  if (state === null) return null;
  if (state.running !== null && covers(state.running.request, question)) return 'answering';
  return state.queued.some((r) => covers(r, question)) ? 'queued' : null;
}

const describes = (r: Req, id: string): boolean =>
  ('describe' in r && r.describe.includes(id)) || ('jobs' in r && r.jobs.includes('describeAll'));

/** Whether the agent is describing a node now, has it queued, or neither. */
export function describeProgress(state: AgentState | null, id: string): 'working' | 'queued' | null {
  if (state === null) return null;
  if (state.running !== null && describes(state.running.request, id)) return 'working';
  return state.queued.some((r) => describes(r, id)) ? 'queued' : null;
}

/** The latest agent state: replaced by each well-formed `agent` event. */
export function agentStateOf(prev: AgentState | null, e: SseEvent): AgentState | null {
  const d = e.data as Partial<AgentState> | null;
  if (e.event !== 'agent' || typeof d !== 'object' || d === null || !Array.isArray(d.queued) || !Array.isArray(d.log)) return prev;
  return d as AgentState;
}
