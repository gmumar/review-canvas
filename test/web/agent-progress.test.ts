import { expect, test } from 'vitest';
import { agentStateOf, describeProgress, questionProgress } from '../../web/agent/progress.ts';
import type { AgentState } from '../../web/api.ts';

const rec = (request: unknown) => ({ id: 1, request, startedAt: '', finishedAt: null, exitCode: null, ok: null, error: null, wrote: 0, stopped: false }) as AgentState['running'];
const st = (running: unknown, queued: unknown[] = []): AgentState => ({ running: running === null ? null : rec(running), queued, last: null, log: [] }) as AgentState;

test('a question is being answered when the running request names it or runs the questions job', () => {
  expect(questionProgress(st({ questions: [3, 7] }), 7)).toBe('answering');
  expect(questionProgress(st({ jobs: ['describe', 'questions'] }), 9)).toBe('answering');
  expect(questionProgress(st({ questions: [3] }), 7)).toBe(null);
  expect(questionProgress(st({ test: true }), 7)).toBe(null);
});

test('a question is queued when only a queued request covers it', () => {
  expect(questionProgress(st({ jobs: ['gaps'] }, [{ questions: [7] }]), 7)).toBe('queued');
  expect(questionProgress(st(null, [{ jobs: ['questions'] }]), 1)).toBe('queued');
  expect(questionProgress(st(null), 1)).toBe(null);
  expect(questionProgress(null, 1)).toBe(null);
});

test('agentStateOf reads agent events and ignores others', () => {
  const s = st(null);
  expect(agentStateOf(null, { event: 'agent', data: s })).toBe(s);
  expect(agentStateOf(s, { event: 'annotation', data: {} })).toBe(s);
  expect(agentStateOf(s, { event: 'agent', data: 5 })).toBe(s);
});

test('a node is being described when a run names it or runs a describe job', () => {
  expect(describeProgress(st({ describe: ['a', 'b'] }), 'b')).toBe('working');
  expect(describeProgress(st({ jobs: ['describeAll'] }), 'x')).toBe('working');
  expect(describeProgress(st({ test: true }, [{ describe: ['x'] }]), 'x')).toBe('queued');
  expect(describeProgress(st({ describe: ['a'] }), 'x')).toBe(null);
  expect(describeProgress(null, 'x')).toBe(null);
});
