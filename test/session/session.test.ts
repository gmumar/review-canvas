import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { groupKey, openSession, stepKey } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

const TWO = 'sym:f2.py#two:function';

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-session-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const specPath = path.join(tmp, 'spec.md');
  await fs.writeFile(specPath, '# Plan\n- add `two` to f2\n- something unrelated\n');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', specPath, fetch: false, gh: offlineGh });
  cleanups.push(async () => { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return session;
}

test('keys are order independent and analysis has steps', async () => {
  expect(groupKey(['b', 'a'])).toBe(groupKey(['a', 'b']));
  expect(groupKey(['a'])).toMatch(/^group:[0-9a-f]{12}$/);
  expect(stepKey(['a'], { startLine: 3, endLine: 9 })).toMatch(/^step:[0-9a-f]{12}@3-9$/);
  const s = await setup();
  expect(s.analysis.steps.length).toBeGreaterThan(0);
  expect(s.specPath).not.toBeNull();
}, 60000);

test('a valid write emits one annotation event and describe returns it fresh', async () => {
  const s = await setup();
  const events: unknown[] = [];
  s.events.on('annotation', (a) => events.push(a));
  const v = await s.write({ kind: 'description', target: TWO, text: 'Returns the constant two.', citations: [{ node: TWO }] });
  expect(v.ok).toBe(true);
  expect(v.annotation?.commit).toBe(s.head.commit);
  expect(events).toHaveLength(1);
  expect(s.describe(TWO)).toEqual({ text: 'Returns the constant two.', stale: false, author: 'agent' });
}, 60000);

test('an invalid write saves nothing', async () => {
  const s = await setup();
  const events: unknown[] = [];
  s.events.on('annotation', (a) => events.push(a));
  const v = await s.write({ kind: 'description', target: 'sym:nope.py#x:function', text: 'x', citations: [] });
  expect(v.ok).toBe(false);
  expect(s.annotations.list()).toHaveLength(0);
  expect(events).toHaveLength(0);
}, 60000);

test('line-range citations are checked against the blob line count', async () => {
  const s = await setup();
  const ok = await s.write({ kind: 'description', target: TWO, text: 'Constant.', citations: [{ path: 'f2.py', startLine: 1, endLine: 2 }] });
  expect(ok.ok).toBe(true);
  const bad = await s.write({ kind: 'description', target: TWO, text: 'Constant.', citations: [{ path: 'f2.py', startLine: 1, endLine: 40 }] });
  expect(bad.ok).toBe(false);
}, 60000);

test('a contradicts spec-link marks the item possibly-contradicted', async () => {
  const s = await setup();
  const item = s.analysis.spec!.items.find(i => i.text.includes('two'))!;
  const v = await s.write({
    kind: 'spec-link', target: TWO, text: 'Does the opposite.', citations: [{ node: TWO }],
    link: { from: item.id, to: TWO }, data: { relation: 'contradicts' },
  });
  expect(v.ok).toBe(true);
  const view = s.specView()!;
  expect(view.status[item.id]).toBe('possibly-contradicted');
  const link = view.links.find(l => 'annotationId' in l)!;
  expect(link).toMatchObject({ trust: 'ai', via: 'symbol', relation: 'contradicts', item: item.id, status: 'active' });
  await s.review((link as { annotationId: number }).annotationId, 'accepted');
  expect(s.specView()!.links.find(l => 'annotationId' in l)).toMatchObject({ status: 'accepted' });
}, 60000);

test('an implements spec-link removes the node from notInSpec', async () => {
  const s = await setup();
  const item = s.analysis.spec!.items.find(i => i.text.includes('unrelated'))!;
  const node = 'sym:f3.py#three:function';
  await s.write({ kind: 'spec-link', target: node, text: 'Covers it.', citations: [{ node }], link: { from: item.id, to: node }, data: { relation: 'implements' } });
  expect(s.specView()!.notInSpec).not.toContain(node);
}, 60000);

test('a step-title shows in stepsView with title and after', async () => {
  const s = await setup();
  const key = stepKey(s.analysis.steps[0]!.items, s.analysis.steps[0]!.range);
  const v = await s.write({ kind: 'step-title', target: key, text: 'Start here', citations: [], data: { after: 'step:abc' } });
  expect(v.ok).toBe(true);
  const row = s.stepsView().find(x => x.key === key)!;
  expect(row.title).toBe('Start here');
  expect(row.after).toBe('step:abc');
  const g = s.groupsView()[0]!;
  expect(g.title).toBeNull();
}, 60000);

test('ask stores a question and emits', async () => {
  const s = await setup();
  const seen: unknown[] = [];
  s.events.on('question', (q) => seen.push(q));
  const q = s.ask(TWO, 'why?');
  expect(seen).toEqual([q]);
  expect(s.annotations.questions()).toHaveLength(1);
  const r = s.review((await s.write({ kind: 'description', target: TWO, text: 'Constant.', citations: [{ node: TWO }] })).annotation!.id, 'rejected');
  expect(r.status).toBe('rejected');
}, 60000);

test('specView drops links to unknown items or missing targets and flags stale ones', async () => {
  const s = await setup();
  const item = s.analysis.spec!.items.find(i => i.text.includes('two'))!;
  const add = (it: string, target: string, contentHash: string) => s.annotations.add({
    kind: 'spec-link', target, commit: 'old', contentHash, text: 't', data: { item: it, relation: 'implements' }, citations: [], author: 'agent',
  });
  add('GONE-ITEM', TWO, s.head.symbols.get(TWO)!.textHash);
  add(item.id, 'sym:gone.py#x:function', 'h');
  add(item.id, TWO, 'outdated');
  const ai = s.specView()!.links.filter(l => l.trust === 'ai') as { target: string; stale: boolean; item: string }[];
  expect(ai.map(l => [l.item, l.target, l.stale])).toEqual([[item.id, TWO, true]]);
}, 60000);

test('a write whose target cannot be hashed is refused', async () => {
  const s = await setup();
  s.analysis.areas.push({ id: 'area:ghost', dir: 'ghost', files: [] });
  const v = await s.write({ kind: 'description', target: 'area:ghost', text: 'x', citations: [{ node: TWO }] });
  expect(v).toEqual({ ok: false, reason: 'cannot hash area:ghost' });
  const w = await s.write({ kind: 'description', target: 'layer:1', text: 'x', citations: [{ node: TWO }] });
  expect(w.ok).toBe(false);
}, 60000);

test('the store is keyed on the git toplevel, not the given subfolder', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-session-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  await fs.mkdir(path.join(r.dir, 'sub'));
  const a = await openSession({ repoDir: path.join(r.dir, 'sub'), top: 'feat-3', fetch: false, gh: offlineGh });
  const b = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  cleanups.push(async () => { a.close(); b.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  expect(await fs.readdir(path.join(tmp, 'home'))).toHaveLength(1);
}, 60000);

test('select emits selection; review emits annotation; annotationsFor reports stale', async () => {
  const session = await setup();
  const seen: string[] = [];
  session.events.on('selection', () => seen.push('selection'));
  session.events.on('annotation', () => seen.push('annotation'));
  session.select([TWO]);
  expect(session.selection).toEqual({ nodes: [TWO] });
  expect(seen).toEqual(['selection']);
  const v = await session.write({
    kind: 'description', target: TWO, text: 'adds two', data: {}, citations: [{ node: TWO }],
  } as never);
  expect(v.ok).toBe(true);
  const id = v.annotation!.id;
  seen.length = 0;
  session.review(id, 'accepted');
  expect(seen).toEqual(['annotation']);
  const list = session.annotationsFor(TWO);
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ kind: 'description', text: 'adds two', stale: false, status: 'accepted' });
  expect(session.events.getMaxListeners()).toBe(100);
}, 60000);
