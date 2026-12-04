import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { buildPrompt, JOB_KINDS, listJobs, sameRequest } from '../../src/agent/jobs.ts';
import { RULES } from '../../src/mcp/prompts.ts';
import { openSession } from '../../src/session/session.ts';
import { listPending } from '../../src/session/pending.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-jobs-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  cleanups.push(async () => { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return session;
}

test('listJobs gives the fixed kinds and labels, with counts from list_pending', async () => {
  const s = await setup();
  const jobs = listJobs(s);
  expect(jobs.map(j => j.kind)).toEqual([...JOB_KINDS]);
  expect(jobs.map(j => j.label)).toEqual([
    'Describe functions and files', 'Title steps and name groups', 'Link changes to the spec',
    'Fill gaps in call paths', 'Answer my questions', 'Describe the whole codebase',
  ]);
  const p = listPending(s, Number.MAX_SAFE_INTEGER);
  const count = (k: string) => jobs.find(j => j.kind === k)!.count;
  expect(count('describe')).toBe(p.descriptions.length);
  expect(count('titles')).toBe(p.steps.length + p.groups.length);
  expect(count('spec')).toBe(p.unlinked.length);
  expect(count('gaps')).toBe(p.gaps.length);
  expect(count('describeAll')).toBe(listPending(s, Number.MAX_SAFE_INTEGER, 'all').descriptions.length);
  expect(count('describeAll')).toBeGreaterThan(count('describe'));
  const before = count('questions');
  s.ask('file:f1.py', 'why?');
  expect(listJobs(s).find(j => j.kind === 'questions')!.count).toBe(before + 1);
});

test('a jobs prompt has the header, fixed job order and the rules', () => {
  const t = buildPrompt({ jobs: ['gaps', 'describe'] });
  expect(t.startsWith('Do these jobs with the review-canvas tools, in this order:\n')).toBe(true);
  expect(t.indexOf('set_description')).toBeGreaterThan(0);
  expect(t.indexOf('set_description')).toBeLessThan(t.indexOf('propose_gap_link'));
  expect(t.endsWith(RULES)).toBe(true);
  expect(t).not.toContain('set_step_title');
});

test('a questions prompt lists the ids and only answers', () => {
  const t = buildPrompt({ questions: [3, 7] });
  expect(t).toContain('3, 7');
  expect(t).toContain('answer_question');
  expect(t).not.toContain('set_step_title');
});

test('the test prompt reads only', () => {
  const t = buildPrompt({ test: true });
  expect(t).toContain('get_stack');
  for (const w of ['set_description', 'set_step_title', 'name_change_group', 'propose_', 'answer_question']) expect(t).not.toContain(w);
});

test('sameRequest ignores order and compares kinds', () => {
  expect(sameRequest({ jobs: ['spec', 'gaps'] }, { jobs: ['gaps', 'spec'] })).toBe(true);
  expect(sameRequest({ jobs: ['spec'] }, { jobs: ['gaps'] })).toBe(false);
  expect(sameRequest({ jobs: ['spec'] }, { questions: [1] })).toBe(false);
  expect(sameRequest({ questions: [2, 1] }, { questions: [1, 2] })).toBe(true);
  expect(sameRequest({ test: true }, { test: true })).toBe(true);
  expect(sameRequest({ test: true }, { jobs: ['spec'] })).toBe(false);
});

test('question prompts carry the answer style', async () => {
  const { ANSWER_STYLE } = await import('../../src/mcp/prompts.ts');
  expect(buildPrompt({ questions: [1] })).toContain(ANSWER_STYLE);
  expect(buildPrompt({ jobs: ['questions'] })).toContain(ANSWER_STYLE);
  expect(buildPrompt({ jobs: ['gaps'] })).not.toContain(ANSWER_STYLE);
});

test('the whole-code describe job pages through list_pending with the all scope', () => {
  const t = buildPrompt({ jobs: ['describeAll'] });
  expect(t).toContain('scope "all"');
  expect(t).toContain('set_description');
});

test('a describe prompt names the nodes and only describes', () => {
  const t = buildPrompt({ describe: ['sym:a.py#f:function', 'file:a.py'] });
  expect(t).toContain('sym:a.py#f:function, file:a.py');
  expect(t).toContain('set_description');
  expect(t).not.toContain('answer_question');
  expect(sameRequest({ describe: ['b', 'a'] }, { describe: ['a', 'b'] })).toBe(true);
  expect(sameRequest({ describe: ['a'] }, { questions: [1] })).toBe(false);
});
