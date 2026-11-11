import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, type Store } from '../../src/store/store.ts';
import { storePathFor } from '../../src/store/location.ts';
import type { Edge, FileFacts, UnresolvedRef } from '../../src/graph/types.ts';

let dir: string;
let store: Store;
const savedHome = process.env.REVIEW_CANVAS_HOME;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'rc-store-'));
  store = openStore(join(dir, 'nested', 'graph.sqlite'));
});
afterEach(async () => {
  store.close();
  if (savedHome === undefined) delete process.env.REVIEW_CANVAS_HOME;
  else process.env.REVIEW_CANVAS_HOME = savedHome;
  await rm(dir, { recursive: true, force: true });
});

describe('store', () => {
  it('round-trips blob facts', () => {
    const facts: FileFacts = {
      symbols: [{
        name: 'f', qualifiedName: 'f', kind: 'function', ordinal: 0, startLine: 1, endLine: 3,
        hasChildren: false, textHash: 'a', tokensHash: 'b', codeHash: 'c', codeTokens: 3,
      }],
      refs: [{ name: 'g', kind: 'call', line: 2, enclosing: 0, member: false }],
      imports: [{ source: './x', line: 1 }], entries: [],
    };
    expect(store.hasBlob('b1', 'typescript')).toBe(false);
    store.putBlob('b1', 'typescript', facts, 'parsed');
    expect(store.hasBlob('b1', 'typescript')).toBe(true);
    expect(store.getBlobFacts('b1', 'typescript')).toEqual(facts);
    store.putBlob('b2', null, null, 'skipped');
    expect(store.hasBlob('b2', null)).toBe(true);
    expect(store.getBlobFacts('b2', null)).toBeNull();
  });

  it('commit files and graph are per commit', () => {
    const files = [{ path: 'a.ts', blobSha: 'b1', lang: 'typescript' as const, status: 'parsed' as const }];
    expect(store.hasCommit('c1')).toBe(false);
    store.putCommit('c1', files, 0);
    expect(store.hasCommit('c1')).toBe(true);
    expect(store.getCommitFiles('c1')).toEqual(files);

    const edge: Edge = { src: 'file:a.ts', dst: 'sym:a.ts#f:function', kind: 'calls', trust: 'certain', source: 'ast' };
    const unres: UnresolvedRef = { src: 'sym:a.ts#f:function', name: 'g', kind: 'call', path: 'a.ts', line: 2, member: true, receiver: 'x.y' };
    store.replaceGraph('c1', [edge], [unres]);
    expect(store.getEdges('c1', { kind: 'calls' })).toEqual([edge]);
    expect(store.getEdges('c1', { kind: 'imports' })).toEqual([]);
    expect(store.getEdges('c1', { src: edge.src, dst: edge.dst })).toEqual([edge]);
    expect(store.getEdges('c2')).toEqual([]);
    expect(store.getUnresolved('c1')).toEqual([unres]);

    store.replaceGraph('c1', [], []);
    expect(store.getEdges('c1')).toEqual([]);
    expect(store.getUnresolved('c1')).toEqual([]);
  });

  it('getChangedPaths', () => {
    const f = (path: string, blobSha: string) => ({ path, blobSha, lang: null, status: 'unsupported' as const });
    store.putCommit('A', [f('a', 'x'), f('b', 'y')], 0);
    store.putCommit('B', [f('a', 'x'), f('b', 'z'), f('c', 'w')], 0);
    expect(store.getChangedPaths('A', 'B')).toEqual(['b', 'c']);
    expect(store.getChangedPaths('B', 'A')).toEqual(['b', 'c']);
    expect(store.getChangedPaths('A', 'A')).toEqual([]);
  });

  it('pr cache replaces the whole cache and records fetch time', () => {
    const pr = { number: 1, title: 't', body: 'b', url: 'u', headRefName: 'feat', baseRefName: 'main' };
    expect(store.getPrCacheTime()).toBeNull();
    store.putPrCache([pr, { ...pr, number: 3, headRefName: 'closed' }]);
    expect(store.getPrCacheTime()).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    store.putPrCache([{ ...pr, title: 't2' }, { ...pr, number: 2, headRefName: 'other' }]);
    const got = store.getPrCache();
    expect(got).toHaveLength(2);
    expect(got.find((p) => p.headRefName === 'feat')?.title).toBe('t2');
    expect(got.some((p) => p.headRefName === 'closed')).toBe(false);
  });

  it('keys blob facts by sha and language', () => {
    store.putBlob('same', 'javascript', { symbols: [], refs: [], imports: [], entries: [] }, 'parsed');
    expect(store.hasBlob('same', 'javascript')).toBe(true);
    expect(store.hasBlob('same', 'typescript')).toBe(false);
    expect(store.getBlobFacts('same', 'typescript')).toBeNull();
  });
});

describe('storePathFor', () => {
  it('treats an empty REVIEW_CANVAS_HOME as unset', async () => {
    process.env.REVIEW_CANVAS_HOME = '';
    const p = await storePathFor(dir);
    expect(p.startsWith(join(homedir(), '.cache', 'review-canvas'))).toBe(true);
  });

  it('uses REVIEW_CANVAS_HOME', async () => {
    process.env.REVIEW_CANVAS_HOME = dir;
    const repo = join(dir, 'repo');
    await mkdir(repo);
    const p = await storePathFor(repo);
    expect(p.startsWith(dir)).toBe(true);
    expect(p).toMatch(/\/[0-9a-f]{16}\/graph\.sqlite$/);
  });
});

describe('extractor version', () => {
  it('is checked by default using INDEX_VERSION', () => {
    const path = join(dir, 'def.sqlite');
    const a = openStore(path, { indexVersion: 1 });
    a.putBlob('b1', 'python', { symbols: [], refs: [], imports: [], entries: [] }, 'parsed');
    a.close();
    const b = openStore(path);
    expect(b.hasBlob('b1', 'python')).toBe(false);
    b.putBlob('b2', 'python', { symbols: [], refs: [], imports: [], entries: [] }, 'parsed');
    b.close();
    const c = openStore(path);
    expect(c.hasBlob('b2', 'python')).toBe(true);
    c.close();
  });

  it('drops cached blobs when the extractor version changes', () => {
    const path = join(dir, 'ver.sqlite');
    const a = openStore(path, { indexVersion: 1 });
    a.putBlob('b1', 'python', { symbols: [], refs: [], imports: [], entries: [] }, 'parsed');
    a.close();
    const same = openStore(path, { indexVersion: 1 });
    expect(same.hasBlob('b1', 'python')).toBe(true);
    same.close();
    const b = openStore(path, { indexVersion: 2 });
    expect(b.hasBlob('b1', 'python')).toBe(false);
    b.close();
  });

  it('old schema is rebuilt on version change', () => {
    const path = join(dir, 'old.sqlite');
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE blobs (sha TEXT PRIMARY KEY, lang TEXT, status TEXT, facts_json TEXT)');
    old.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    old.exec("INSERT INTO meta (key, value) VALUES ('extractor_version', '3')");
    old.close();
    const s = openStore(path);
    const facts = (n: string) => ({ symbols: [], refs: [], imports: [{ source: n, line: 1 }], entries: [] });
    s.putBlob('x', 'python', facts('py'), 'parsed');
    s.putBlob('x', 'go', facts('go'), 'parsed');
    expect(s.getBlobFacts('x', 'go')).toEqual(facts('go'));
    expect(s.getBlobFacts('x', 'python')).toEqual(facts('py'));
    s.close();
  });
});
