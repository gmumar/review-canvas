import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, expect, test } from 'vitest';
import { createMcpServer } from '../../src/mcp/server.ts';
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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-mcpw-'));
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

test('set_description with a valid citation is ok and shows in get_node', async () => {
  const { call } = await setup();
  const w = await call('set_description', { target: TWO, text: 'Calls `two` helper.', citations: [{ node: TWO }] });
  expect(w.isError).toBe(false);
  expect(w.json.ok).toBe(true);
  expect((await call('get_node', { id: TWO })).json.description.text).toBe('Calls `two` helper.');
}, 60000);

test('set_description with a misspelt name is rejected with did-you-mean', async () => {
  const { call } = await setup();
  const w = await call('set_description', { target: TWO, text: 'Uses `shred` here.', citations: [{ node: TWO }] });
  expect(w.isError).toBe(true);
  expect(w.text).toMatch(/did you mean/i);
}, 60000);

test('name_change_group with an unknown key is rejected', async () => {
  const { call } = await setup();
  const w = await call('name_change_group', { group: 'group:deadbeef0000', title: 'Nope' });
  expect(w.isError).toBe(true);
  expect(w.text).toContain('target group:deadbeef0000 not found');
}, 60000);

test('set_step_title shows in get_change_groups', async () => {
  const { call, session } = await setup();
  const key = session.stepsView()[0]!.key;
  expect((await call('set_step_title', { step: key, title: 'First step' })).json.ok).toBe(true);
  const steps = (await call('get_change_groups')).json.steps as { key: string; title: string }[];
  expect(steps.find(x => x.key === key)?.title).toBe('First step');
}, 60000);

test('answer_question answers an asked question and clears it from pending', async () => {
  const { call, session } = await setup();
  const q = session.ask(TWO, 'What does this do?');
  expect((await call('list_pending')).json.questions).toEqual([{ id: q.id, target: TWO, text: 'What does this do?' }]);
  const w = await call('answer_question', { question: q.id, text: 'It is `two`.', citations: [{ node: TWO }] });
  expect(w.isError).toBe(false);
  expect((await call('list_pending')).json.questions).toEqual([]);
}, 60000);

test('lists the 3 prompts and prep prompt names set_step_title', async () => {
  const { client } = await setup();
  const names = (await client.listPrompts()).prompts.map(p => p.name);
  expect(names).toEqual(expect.arrayContaining(['prep_stack_for_review', 'fill_in_the_gaps', 'answer_my_review_questions']));
  const qp = await client.getPrompt({ name: 'answer_my_review_questions' });
  expect((qp.messages[0]!.content as { text: string }).text).toContain('id, a target and the question text');
  const p = await client.getPrompt({ name: 'prep_stack_for_review' });
  const text = (p.messages[0]!.content as { text: string }).text;
  expect(text).toContain('set_step_title');
  expect(text).toContain('Cite every node you mention; backtick code names; never guess. If a write is rejected, read the reason and retry.');
}, 60000);

test('step title may backtick its own items; unrelated names are still rejected', async () => {
  const { call, session } = await setup();
  const step = session.stepsView().find(st => st.items.some(i => i.startsWith('sym:')))!;
  const own = session.head.symbols.get(step.items.find(i => i.startsWith('sym:'))!)!;
  const ok = await call('set_step_title', { step: step.key, title: `Adds \`${own.name}\`` });
  expect(ok.isError).toBe(false);
  const other = [...session.head.symbols.values()].find(x => x.name === 'shared')!;
  const bad = await call('set_step_title', { step: step.key, title: `Touches \`${other.name}\`` });
  expect(bad.isError).toBe(true);
}, 60000);

test('a step with a removed item can still be titled', async () => {
  const { call, session } = await setup();
  const step = session.analysis.steps[0]!;
  step.items.push('sym:gone.py#old:function');
  const w = await call('set_step_title', { step: session.stepsView()[0]!.key, title: 'With removal' });
  expect(w.isError).toBe(false);
  expect(session.annotations.list({ kind: 'step-title' }).at(-1)!.citations).toEqual([]);
}, 60000);

test('name_change_group accepts its own item symbol backticked', async () => {
  const { call, session } = await setup();
  const g = session.groupsView().find(x => x.items.some(i => session.head.symbols.has(i.id)))!;
  const sym = session.head.symbols.get(g.items.find(i => session.head.symbols.has(i.id))!.id)!;
  const w = await call('name_change_group', { group: g.key, title: `Changes \`${sym.name}\`` });
  expect(w.isError).toBe(false);
}, 60000);

test('overlong or multi-line titles and descriptions are rejected', async () => {
  const { call, client, session } = await setup();
  const long = await client.callTool({ name: 'set_description', arguments: { target: TWO, text: 'x'.repeat(2001), citations: [{ node: TWO }] } });
  expect(long.isError).toBe(true);
  const multi = await call('set_description', { target: TWO, text: 'a\nb', citations: [{ node: TWO }] });
  expect(multi).toMatchObject({ isError: true, text: 'must be one line' });
  const key = session.groupsView()[0]!.key;
  expect((await call('name_change_group', { group: key, title: 'a\nb' })).text).toBe('must be one line');
  const step = session.stepsView()[0]!.key;
  expect((await call('set_step_title', { step, title: 'ok', after: 'a\nb' })).isError).toBe(true);
}, 60000);

test('set_description does not advertise layer: targets', async () => {
  const { client } = await setup();
  const t = (await client.listTools()).tools.find(x => x.name === 'set_description')!;
  expect(t.description).not.toContain('layer:');
}, 60000);

test('prompts point steps at get_change_groups and cover all six pending lists', async () => {
  const { client } = await setup();
  const text = async (name: string) => ((await client.getPrompt({ name })).messages[0]!.content as { text: string }).text;
  expect(await text('prep_stack_for_review')).toMatch(/3\. .*get_change_groups/);
  const fill = await text('fill_in_the_gaps');
  for (const list of ['descriptions', 'gaps', 'questions', 'unlinked', 'groups', 'steps']) expect(fill).toContain(`- ${list}:`);
}, 60000);
