import type { AnnotationKind, Annotation, Question } from '../src/annotations/store.ts';
import type { ChangeGroup } from '../src/analysis/groups.ts';
import type { ReadingStep } from '../src/analysis/reading.ts';
import type { ReviewStep, Story } from '../src/analysis/steps.ts';
import type { RiskSignal } from '../src/analysis/risk.ts';
import type { EntryPath } from '../src/analysis/entries.ts';
import type { FlowDiff } from '../src/flow/compare.ts';
import type { FlowPath, Gap } from '../src/flow/trace.ts';
import type { Trust } from '../src/graph/types.ts';
import type { SpecItem } from '../src/spec/parse.ts';
import type { SpecLink } from '../src/spec/link.ts';
import type { AiSpecLink, SpecStatus } from '../src/session/session.ts';
import type { SymbolDiff } from '../src/view/diff.ts';
import type { SearchHit } from '../src/view/search.ts';
import type { BlastHit, BlastRadius } from '../src/analysis/blast.ts';
import type { TreeNode, TreeLink } from '../src/view/tree.ts';
import type { Screen, CardsScreen, FocusScreen, Card, Crumb, ScreenLink } from '../src/view/screen.ts';
export type { TreeNode, TreeLink };
export type { SearchHit, BlastHit, BlastRadius };
export type { Screen, CardsScreen, FocusScreen, Card, Crumb, ScreenLink, Annotation, AnnotationKind, Question, Trust, SymbolDiff, FlowDiff, EntryPath, Gap, RiskSignal };

import type { AgentState } from '../src/agent/runner.ts';
import type { JobKind, JobInfo } from '../src/agent/jobs.ts';
import type { AgentDto } from '../src/server/agent-route.ts';
export type { AgentState, JobKind, JobInfo, AgentDto };

export type ReadingOrder = 'steps' | 'spec' | 'tests-first' | 'by-pr';
/** `layers` query value: the whole stack, one layer, or layers up to and including one. */
export type LayersParam = 'stack' | `one:${number}` | `upto:${number}`;

export interface StackDto {
  base: { branch: string; sha: string };
  /** No changes: the branch opened as it is, to explore. Null when there is something to review. */
  explore: string | null;
  head: string;
  source: string;
  notes: string[];
  layers: { index: number; branch: string; pr: { number: number; title: string; url: string } | null; changes: Record<string, number> }[];
  steps: number;
}
export interface NodeDto {
  id: string;
  at: 'head' | 'base';
  tone: 'changed' | 'neighbour' | 'faded';
  facts: { kind: string; name?: string; qualifiedName?: string; path?: string; startLine?: number; endLine?: number };
  descriptions: (Annotation & { stale: boolean })[];
  risks: RiskSignal[];
  testedBy: string[];
  spec: (SpecLink | AiSpecLink)[];
  groups: { key: string; id: string; title: string | null }[];
  steps: { key: string; id: string; title: string | null }[];
  questions: (Question & { answer: Annotation | null })[];
  /** Unchanged callers (up to 3 hops back) a change here may break; empty unless the symbol changed. */
  blast: BlastRadius;
}
export type SpecViewDto =
  | { items: SpecItem[]; links: (SpecLink | AiSpecLink)[]; status: Record<string, SpecStatus>; notInSpec: string[] }
  | { spec: null };
export type GroupDto = ChangeGroup & { key: string; title: string | null; stale: boolean };
/** `at`, `page` and `lit` say where the step is shown: the screen, its page and the items to light there. */
export type StepDto = ReviewStep & { key: string; title: string | null; after: string | null; at: string; page: number; lit: string[] };
export type StoryDto = Story;
export interface GroupsDto { groups: GroupDto[]; stories: StoryDto[]; steps: StepDto[] }
export type ReadingStepDto = ReadingStep & { narration: Annotation | null };
export interface ReadingDto { order: ReadingOrder; steps: ReadingStepDto[] }
export type FlowPathDto = Omit<FlowPath, 'gaps'> & { gaps: (Gap & { key: string; filled: { to: string; annotationId: number } | null })[] };
export interface TraceCompareDto {
  before: FlowPathDto; after: FlowPathDto; diff: FlowDiff;
  /** Ids in either trace whose tone is changed. */
  changed: string[];
  /** Before-trace node id -> its id in head; a removed node has no entry. */
  headIds: Record<string, string>;
}
export interface PathsDto { id: string; paths: EntryPath[] }
export interface TestsDto { id: string; tests: string[]; trust: Trust }

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const TOKEN_KEY = 'rc-token';
let cachedToken: string | null = null;

/** Forgets the token read so far (tests). */
export function resetToken(): void { cachedToken = null; }

/**
 * The bearer token. `review-canvas serve` opens (and prints) a link with `?token=…`; the page keeps it for later
 * reloads and drops it from the address bar. The page itself carries no token, so loading it grants nothing.
 */
export function token(): string {
  if (cachedToken !== null) return cachedToken;
  if (typeof window === 'undefined') return '';
  const fromUrl = new URLSearchParams(window.location.search).get('token');
  if (fromUrl) {
    cachedToken = fromUrl;
    try { localStorage.setItem(TOKEN_KEY, fromUrl); } catch { /* storage off: this load still works */ }
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash);
  } else {
    try { cachedToken = localStorage.getItem(TOKEN_KEY) ?? ''; } catch { cachedToken = ''; }
  }
  return cachedToken;
}

export const NO_TOKEN = 'Not signed in: open the link that review-canvas serve printed in your terminal.';

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token()}`);
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    if (res.status === 401) throw new ApiError(401, NO_TOKEN);
    let msg = res.statusText;
    try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* keep statusText */ }
    throw new ApiError(res.status, msg);
  }
  return (await res.json()) as T;
}

const enc = encodeURIComponent;
const post = <T>(path: string, body: unknown): Promise<T> => api<T>(path, { method: 'POST', body: JSON.stringify(body) });

import type { CompareDto, CompareHead } from './shell/compare.ts';
export type { CompareDto, CompareHead };
export const getCompare = (): Promise<CompareDto> => api('/api/compare');
export const postCompare = (base: string, head: CompareHead): Promise<{ ok: true }> => post('/api/compare', { base, head });
export const getStack = (): Promise<StackDto> => api('/api/stack');
export type Scope = 'changes' | 'all';
export const getScreen = (at: string, layers: LayersParam = 'stack', page = 0, order: ReadingOrder = 'steps', scope: Scope = 'changes'): Promise<Screen> => {
  const q = new URLSearchParams({ at });
  if (scope !== 'changes') q.set('scope', scope);
  if (layers !== 'stack') q.set('layers', layers);
  if (order !== 'steps') q.set('order', order);
  if (page > 0) q.set('page', String(page));
  return api(`/api/screen?${q.toString()}`);
};
export interface TreeDto { nodes: TreeNode[]; links: TreeLink[] }
export const getTree = (open: string[], keep: string[], layers: LayersParam = 'stack', trace = false, scope: Scope = 'changes'): Promise<TreeDto> => {
  const q = new URLSearchParams();
  if (scope !== 'changes') q.set('scope', scope);
  if (open.length > 0) q.set('open', open.join(','));
  if (keep.length > 0) q.set('keep', keep.join(','));
  if (trace && keep.length > 0) q.set('flow', '1');
  if (layers !== 'stack') q.set('layers', layers);
  const qs = q.toString();
  return api(`/api/tree${qs ? `?${qs}` : ''}`);
};
export const getNode = (id: string): Promise<NodeDto> => api(`/api/node/${enc(id)}`);
export const getSearch = (q: string): Promise<{ q: string; hits: SearchHit[] }> => api(`/api/search?q=${enc(q)}`);
export const getDiff = (id: string): Promise<SymbolDiff> => api(`/api/diff/${enc(id)}`);
export const getSpec = (): Promise<SpecViewDto> => api('/api/spec');
export const getGroups = (layers: LayersParam = 'stack', scope: Scope = 'changes'): Promise<GroupsDto> => {
  const q = new URLSearchParams();
  if (layers !== 'stack') q.set('layers', layers);
  if (scope !== 'changes') q.set('scope', scope);
  const qs = q.toString();
  return api(`/api/groups${qs ? `?${qs}` : ''}`);
};
export const getReading = (order: ReadingOrder = 'steps'): Promise<ReadingDto> => api(`/api/reading?order=${enc(order)}`);
export function getTrace(id: string, dir: 'forward' | 'backward', before: true): Promise<TraceCompareDto>;
export function getTrace(id: string, dir: 'forward' | 'backward', before?: false): Promise<FlowPathDto>;
export function getTrace(id: string, dir: 'forward' | 'backward', before = false): Promise<FlowPathDto | TraceCompareDto> {
  return api(`/api/trace?id=${enc(id)}&dir=${dir}${before ? '&before=1' : ''}`);
}
export const getPaths = (id: string): Promise<PathsDto> => api(`/api/paths/${enc(id)}`);
export const getTests = (id: string): Promise<TestsDto> => api(`/api/tests/${enc(id)}`);
export const postSelect = (nodes: string[]): Promise<{ ok: true }> => post('/api/select', { nodes });
export const postReview = (id: number, status: 'accepted' | 'rejected'): Promise<Annotation> => post('/api/review', { id, status });
export const getHidden = (): Promise<{ hidden: Record<string, string> }> => api('/api/hidden');
export const postHidden = (hidden: Record<string, string>): Promise<{ hidden: Record<string, string> }> => post('/api/hidden', { hidden });
export const postQuestion = (target: string, text: string): Promise<Question> => post('/api/questions', { target, text });
export const getAgent = (): Promise<AgentDto> => api('/api/agent');
export const postAgentRun = (jobs: JobKind[]): Promise<AgentState> => post('/api/agent/run', { jobs });
export const postAgentDescribe = (ids: string[]): Promise<AgentState> => post('/api/agent/run', { describe: ids });
export const postAgentTest = (): Promise<AgentState> => post('/api/agent/run', { test: true });
export const postAgentStop = (): Promise<AgentState> => post('/api/agent/stop', {});
