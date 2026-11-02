import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../../src/store/store.ts';
import { openAnnotations, type Annotation } from '../../src/annotations/store.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function setup() {
  const tmp = mkdtempSync(join(tmpdir(), 'rc-ann-'));
  const path = join(tmp, 'g.sqlite');
  const store = openStore(path);
  cleanups.push(() => rmSync(tmp, { recursive: true, force: true }));
  return { tmp, path, store, ann: openAnnotations(store.db) };
}

const base = (over: Partial<Omit<Annotation, 'id' | 'createdAt' | 'status'>> = {}): Omit<Annotation, 'id' | 'createdAt' | 'status'> => ({
  kind: 'description', target: 'sym:a.py#f:function', commit: 'c1', contentHash: 'h1', text: 'one',
  data: {}, citations: [], author: 'agent', ...over,
});

test('add then list by target', () => {
  const { store, ann } = setup();
  cleanups.push(() => store.close());
  const a = ann.add(base({ citations: [{ path: 'a.py', startLine: 1 }] }));
  const rows = ann.list({ target: 'sym:a.py#f:function' });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: a.id, status: 'active', text: 'one', citations: [{ path: 'a.py', startLine: 1 }] });
});

test('a second description supersedes the first', () => {
  const { store, ann } = setup();
  cleanups.push(() => store.close());
  ann.add(base());
  ann.add(base({ text: 'two' }));
  expect(ann.list({ target: 'sym:a.py#f:function' }).map((r) => r.text)).toEqual(['two']);
  expect(ann.list()).toHaveLength(1);
});

test('spec-links supersede per item only', () => {
  const { store, ann } = setup();
  cleanups.push(() => store.close());
  const mk = (item: string, text: string) => base({ kind: 'spec-link', target: 'sym:x', data: { item }, text });
  ann.add(mk('S1:1', 'a'));
  ann.add(mk('S1:2', 'b'));
  ann.add(mk('S1:1', 'c'));
  expect(ann.list({ kind: 'spec-link' }).map((r) => r.text).sort()).toEqual(['b', 'c']);
});

test('setStatus rejected then wasRejected', () => {
  const { store, ann } = setup();
  cleanups.push(() => store.close());
  const a = ann.add(base({ kind: 'spec-link', target: 'sym:x', data: { item: 'S1:2' } }));
  expect(ann.wasRejected('spec-link', 'sym:x', 'S1:2')).toBe(false);
  expect(ann.setStatus(a.id, 'rejected').status).toBe('rejected');
  expect(ann.wasRejected('spec-link', 'sym:x', 'S1:2')).toBe(true);
  expect(ann.wasRejected('spec-link', 'sym:x', 'S1:3')).toBe(false);
  expect(ann.list({ status: 'rejected' })).toHaveLength(1);
});

test('wasRejected uses data.to for gap-link', () => {
  const { store, ann } = setup();
  cleanups.push(() => store.close());
  const a = ann.add(base({ kind: 'gap-link', target: 'gap:x', data: { to: 'sym:y' } }));
  ann.setStatus(a.id, 'rejected');
  expect(ann.wasRejected('gap-link', 'gap:x', 'sym:y')).toBe(true);
});

test('setStatus on unknown id throws', () => {
  const { store, ann } = setup();
  cleanups.push(() => store.close());
  expect(() => ann.setStatus(99, 'accepted')).toThrow();
});

test('questions get answered by an answer annotation', () => {
  const { store, ann } = setup();
  cleanups.push(() => store.close());
  const q = ann.addQuestion('sym:x', 'c1', 'why?');
  expect(q.id).toBe(1);
  expect(ann.questions()).toEqual([expect.objectContaining({ id: 1, text: 'why?', answer: null })]);
  ann.add(base({ kind: 'answer', target: `question:${q.id}`, text: 'because' }));
  expect(ann.questions()[0]!.answer?.text).toBe('because');
});

test('annotations survive an index-version rebuild', () => {
  const { path, store, ann } = setup();
  ann.add(base());
  ann.addQuestion('sym:x', 'c1', 'why?');
  store.close();
  const again = openStore(path, { indexVersion: 987654 });
  cleanups.push(() => again.close());
  const ann2 = openAnnotations(again.db);
  expect(ann2.list()).toHaveLength(1);
  expect(ann2.questions()).toHaveLength(1);
});
