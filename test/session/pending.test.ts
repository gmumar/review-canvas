import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { descriptionScope, listPending } from '../../src/session/pending.ts';
import { openSession, sessionGapKeys } from '../../src/session/session.ts';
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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-pending-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const open = (top: string) => openSession({ repoDir: r.dir, top, fetch: false, gh: offlineGh });
  const session = await open('feat-3');
  cleanups.push(async () => { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return { r, session, open, track: (s: Awaited<ReturnType<typeof open>>) => cleanups.push(() => s.close()) };
}

test('fresh session lists areas and changed symbols, and nothing outside scope', async () => {
  const { session: s } = await setup();
  const p = listPending(s);
  for (const a of s.analysis.areas) expect(p.descriptions).toContain(a.id);
  for (const id of s.analysis.changed) expect(p.descriptions).toContain(id);
  const inScope = new Set([...s.analysis.changed, ...Object.keys(s.analysis.neighbours)]);
  for (const d of p.descriptions) {
    if (d.startsWith('sym:')) expect(inScope.has(d)).toBe(true);
  }
  expect(p.descriptions).toEqual(descriptionScope(s));
  expect(p.truncated).toBe(false);
}, 60000);

test('a described symbol leaves the list', async () => {
  const { session: s } = await setup();
  const v = await s.write({ kind: 'description', target: TWO, text: 'Returns two.', citations: [{ node: TWO }] });
  expect(v.ok).toBe(true);
  expect(listPending(s).descriptions).not.toContain(TWO);
}, 60000);

test('a description goes stale after the symbol changes in a new commit', async () => {
  const { r, session: s, open, track } = await setup();
  await s.write({ kind: 'description', target: TWO, text: 'Returns two.', citations: [{ node: TWO }] });
  await r.git('checkout', '-q', '-b', 'feat-4');
  await r.write('f2.py', 'def two():\n    return 22\n');
  await r.commit('change two');
  const s2 = await open('feat-4');
  track(s2);
  expect(s2.describe(TWO)?.stale).toBe(true);
  expect(listPending(s2).descriptions).toContain(TWO);
}, 60000);

test('an asked question is listed until answered', async () => {
  const { session: s } = await setup();
  const q = s.ask(TWO, 'Why two?');
  expect(listPending(s).questions).toEqual([{ id: q.id, target: q.target, text: q.text }]);
  const v = await s.write({ kind: 'answer', target: `question:${q.id}`, text: 'Because.', citations: [{ node: TWO }] });
  expect(v.ok).toBe(true);
  expect(listPending(s).questions).toEqual([]);
}, 60000);

test('titles and gaps are listed from the session keys', async () => {
  const { session: s } = await setup();
  const p = listPending(s);
  expect(p.groups).toEqual(s.groupsView().filter(g => g.class !== 'cosmetic').map(g => g.key));
  expect(p.steps).toEqual(s.stepsView().map(st => st.key));
  expect(p.gaps).toEqual([...new Set(sessionGapKeys(s))]);
  expect(p.unlinked).toEqual([]);
}, 60000);

test('limit caps each list and sets truncated', async () => {
  const { session: s } = await setup();
  s.ask(TWO, 'a');
  s.ask(TWO, 'b');
  const p = listPending(s, 1);
  for (const list of [p.descriptions, p.gaps, p.questions, p.unlinked, p.groups, p.steps]) expect(list.length).toBeLessThanOrEqual(1);
  expect(p.questions).toHaveLength(1);
  expect(p.truncated).toBe(true);
}, 60000);

test('the whole-code scope lists every head symbol and file, not only the changed ones', async () => {
  const { session: s } = await setup();
  const all = descriptionScope(s, 'all');
  for (const [id, sym] of s.head.symbols) {
    expect(all).toContain(id);
    expect(all).toContain(`file:${sym.path}`);
  }
  for (const a of s.analysis.areas) expect(all).toContain(a.id);
  for (const id of descriptionScope(s)) expect(all).toContain(id);
  expect(listPending(s, Number.MAX_SAFE_INTEGER, 'all').descriptions).toEqual(all);
}, 60000);
