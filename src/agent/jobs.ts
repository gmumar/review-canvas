import type { ReviewSession } from '../session/session.ts';
import { listPending } from '../session/pending.ts';
import { ANSWER_STYLE, DESCRIBE_ALL_TEXT, DESCRIBE_ONE_TEXT, DESCRIBE_TEXT, GAP_TEXT, GROUP_NAMES_TEXT, RULES, SPEC_LINK_TEXT, STEP_TITLES_TEXT } from '../mcp/prompts.ts';

export type JobKind = 'describe' | 'titles' | 'spec' | 'gaps' | 'questions' | 'describeAll';
export const JOB_KINDS: readonly JobKind[] = ['describe', 'titles', 'spec', 'gaps', 'questions', 'describeAll'];

export interface JobInfo { kind: JobKind; label: string; count: number }
export type RunRequest = { jobs: JobKind[] } | { questions: number[] } | { describe: string[] } | { test: true };

const LABELS: Record<JobKind, string> = {
  describe: 'Describe functions and files',
  titles: 'Title steps and name groups',
  spec: 'Link changes to the spec',
  gaps: 'Fill gaps in call paths',
  questions: 'Answer my questions',
  describeAll: 'Describe the whole codebase',
};

const HEADER = 'Do these jobs with the review-canvas tools, in this order:';

const JOB_TEXT: Record<JobKind, string> = {
  describe: DESCRIBE_TEXT,
  titles: `${STEP_TITLES_TEXT}\n${GROUP_NAMES_TEXT}`,
  spec: SPEC_LINK_TEXT,
  gaps: `For each gap in list_pending.gaps: ${GAP_TEXT}`,
  describeAll: DESCRIBE_ALL_TEXT,
  questions: 'Answer the reviewer\'s questions. list_pending.questions gives each one\'s id, target and text. For each: get_node and get_source on its target, then answer_question with its id. ' + ANSWER_STYLE,
};

export function listJobs(s: ReviewSession): JobInfo[] {
  const p = listPending(s, Number.MAX_SAFE_INTEGER);
  const counts: Record<JobKind, number> = {
    describe: p.descriptions.length,
    titles: p.steps.length + p.groups.length,
    spec: p.unlinked.length,
    gaps: p.gaps.length,
    questions: p.questions.length,
    describeAll: listPending(s, Number.MAX_SAFE_INTEGER, 'all').descriptions.length,
  };
  return JOB_KINDS.map(kind => ({ kind, label: LABELS[kind], count: counts[kind] }));
}

export function buildPrompt(req: RunRequest): string {
  if ('test' in req) return 'Call get_stack and reply with one line: the stack\'s head commit. Do nothing else.';
  if ('questions' in req) {
    return `Answer the reviewer's questions with ids ${req.questions.join(', ')}. list_pending.questions gives each one's target and text. For each: get_node and get_source on its target, then answer_question with its id. ${ANSWER_STYLE}`;
  }
  if ('describe' in req) return `Describe these nodes: ${req.describe.join(', ')}. For each: ${DESCRIBE_ONE_TEXT}\n${RULES}`;
  const wanted = new Set(req.jobs);
  const parts = JOB_KINDS.filter(k => wanted.has(k)).map(k => JOB_TEXT[k]);
  return [HEADER, ...parts, RULES].join('\n');
}

const sortedUnique = <T>(xs: T[]): T[] => [...new Set(xs)].sort();

export function sameRequest(a: RunRequest, b: RunRequest): boolean {
  if ('test' in a || 'test' in b) return 'test' in a && 'test' in b;
  if ('jobs' in a && 'jobs' in b) return sortedUnique(a.jobs).join() === sortedUnique(b.jobs).join();
  if ('questions' in a && 'questions' in b) return sortedUnique(a.questions).join() === sortedUnique(b.questions).join();
  if ('describe' in a && 'describe' in b) return sortedUnique(a.describe).join() === sortedUnique(b.describe).join();
  return false;
}
