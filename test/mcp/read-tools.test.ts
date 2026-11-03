import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, expect, test } from 'vitest';
import { capList } from '../../src/mcp/format.ts';
import { createMcpServer } from '../../src/mcp/server.ts';
import { descriptionScope } from '../../src/session/pending.ts';
import { openSession } from '../../src/session/session.ts';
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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-mcp-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const client = new Client({ name: 'test', version: '0.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createMcpServer(session).connect(a), client.connect(b)]);
  cleanups.push(async () => { await client.close(); session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0]!.text;
    return { isError: res.isError === true, text, json: res.isError ? null : JSON.parse(text) };
  };
  return { session, client, call };
}

test('capList truncates and flags', () => {
  expect(capList([1, 2, 3], 2)).toEqual({ items: [1, 2], truncated: true });
  expect(capList([1], 2)).toEqual({ items: [1], truncated: false });
});

test('lists every read tool', async () => {
  const { client } = await setup();
  const names = (await client.listTools()).tools.map(t => t.name);
  for (const n of ['get_stack', 'get_overview', 'get_node', 'get_source', 'get_neighbors', 'search_symbols', 'trace_flow',
    'get_spec', 'get_selection', 'list_pending', 'get_change_groups', 'get_entry_paths', 'get_tests_for']) {
    expect(names).toContain(n);
  }
}, 60000);

test('get_stack has 3 layers', async () => {
  const { call } = await setup();
  const { json } = await call('get_stack');
  expect(json.layers).toHaveLength(3);
  expect(json.layers[0]).toHaveProperty('branch');
  expect(Array.isArray(json.steps)).toBe(true);
}, 60000);

test('get_overview, get_selection, list_pending, get_spec, get_change_groups answer', async () => {
  const { call } = await setup();
  expect((await call('get_overview')).json.changed).toBeGreaterThan(0);
  expect((await call('get_selection')).json).toBeNull();
  expect((await call('list_pending')).json.descriptions.length).toBeGreaterThan(0);
  expect((await call('get_spec')).json).toEqual({ spec: null });
  const g = (await call('get_change_groups')).json;
  expect(Array.isArray(g.groups)).toBe(true);
  expect(Array.isArray(g.steps)).toBe(true);
}, 60000);

test('get_source returns numbered lines for an id and for a range', async () => {
  const { call, session } = await setup();
  const sym = session.head.symbols.get(TWO)!;
  const { json } = await call('get_source', { id: TWO });
  expect(json.path).toBe('f2.py');
  expect(json.code.split('\n')[0]).toMatch(new RegExp(`^${sym.startLine}\\| `));
  const r = (await call('get_source', { path: 'f2.py', startLine: 1, endLine: 1 })).json;
  expect(r.code).toBe('1| def two():');
  expect((await call('get_source', { id: 'sym:nope' })).isError).toBe(true);
}, 60000);

test('get_node returns facts, tone and risks; unknown id is an error', async () => {
  const { call } = await setup();
  const { json } = await call('get_node', { id: TWO });
  expect(json.id).toBe(TWO);
  expect(json.tone).toBe('changed');
  expect(json.description).toBeNull();
  const bad = await call('get_node', { id: 'sym:nope' });
  expect(bad.isError).toBe(true);
  expect(bad.text).toBe('not found: sym:nope');
}, 60000);

test('search_symbols honours limit and flags truncation', async () => {
  const { call } = await setup();
  const { json } = await call('search_symbols', { query: 'e', limit: 1 });
  expect(json.items).toHaveLength(1);
  expect(json.truncated).toBe(true);
  const exact = (await call('search_symbols', { query: 'two' })).json;
  expect(exact.items[0].id).toBe(TWO);
}, 60000);

test('trace_flow starts at the id; neighbours, entry paths and tests answer', async () => {
  const { call } = await setup();
  const t = (await call('trace_flow', { id: TWO, direction: 'forward' })).json;
  expect(t.nodes[0]).toBe(TWO);
  expect(t.local.symbolId).toBe(TWO);
  expect(Array.isArray((await call('get_neighbors', { id: TWO })).json.items)).toBe(true);
  expect(Array.isArray((await call('get_entry_paths', { id: TWO })).json)).toBe(true);
  const tests = (await call('get_tests_for', { id: TWO })).json;
  expect(tests.trust).toBe('likely');
  expect(Array.isArray(tests.tests)).toBe(true);
  for (const name of ['trace_flow', 'get_neighbors', 'get_entry_paths', 'get_tests_for']) {
    expect((await call(name, { id: 'sym:nope', direction: 'forward' })).isError).toBe(true);
  }
}, 60000);

test('a removed symbol is readable from the base', async () => {
  const { call, session } = await setup();
  const id = 'sym:shared.py#shared:function';
  expect(session.base.symbols.has(id)).toBe(true);
  session.head.symbols.delete(id);
  const src = (await call('get_source', { id })).json;
  expect(src).toMatchObject({ path: 'shared.py', at: 'base' });
  expect(src.code).toContain('def shared');
  const node = (await call('get_node', { id })).json;
  expect(node).toMatchObject({ id, at: 'base', facts: { name: 'shared', path: 'shared.py' } });
}, 60000);

test('file: nodes in the description scope are neighbour or changed, not faded', async () => {
  const { call, session } = await setup();
  expect((await call('get_node', { id: 'file:f2.py' })).json.tone).toBe('changed');
  const files = descriptionScope(session).filter(id => id.startsWith('file:'));
  expect(files.length).toBeGreaterThan(0);
  for (const id of files) expect(['changed', 'neighbour']).toContain((await call('get_node', { id })).json.tone);
}, 60000);

test('get_change_groups lists item ids, filters by key and truncates', async () => {
  const { call, session } = await setup();
  const all = (await call('get_change_groups')).json;
  expect(all.truncated).toBe(false);
  expect(all.groups.length).toBeGreaterThan(1);
  for (const g of all.groups) for (const item of g.items) expect(typeof item).toBe('string');
  const one = (await call('get_change_groups', { key: all.groups[0].key })).json;
  expect(one.groups.map((g: { key: string }) => g.key)).toEqual([all.groups[0].key]);
  const cut = (await call('get_change_groups', { limit: 1 })).json;
  expect(cut.groups).toHaveLength(1);
  expect(cut.truncated).toBe(true);
  expect(session.groupsView().length).toBe(all.groups.length);
}, 60000);

test('list_pending caps each list at 50 by default', async () => {
  const { call, session } = await setup();
  for (let i = 0; i < 60; i++) session.ask(TWO, `q${i}`);
  const p = (await call('list_pending')).json;
  expect(p.questions).toHaveLength(50);
  expect(p.truncated).toBe(true);
}, 60000);

test('tool descriptions show the real limits', async () => {
  const { client } = await setup();
  const tools = (await client.listTools()).tools;
  expect(tools.find(t => t.name === 'get_change_groups')!.description).toContain('50');
  expect(tools.find(t => t.name === 'get_change_groups')!.description).not.toContain('${');
  const pending = tools.find(t => t.name === 'list_pending')!;
  expect(JSON.stringify(pending.inputSchema)).toContain('default 50');
}, 60000);
