import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { AgentRunner, type AgentState } from '../../src/agent/runner.ts';
import { DEFAULT_COMMAND } from '../../src/agent/command.ts';
import { registerAgentRoutes } from '../../src/server/agent-route.ts';
import { registerQuestionRoute } from '../../src/server/questions-route.ts';
import { registerApi } from '../../src/server/api.ts';
import { startServer } from '../../src/server/http.ts';
import { openSession } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

registerQuestionRoute();
registerAgentRoutes();
registerApi();
const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
const fake = (script: string): string => `${process.execPath} -e ${sq(script)}`;
const HANG = 'console.log(process.pid);setInterval(()=>{},1000)';
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup(command: string | null) {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-agent-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  let runner: AgentRunner | null = null;
  const server = await startServer(session, command === null ? {} : {
    makeAgent: ({ url, token }) => (runner = new AgentRunner({
      session, repoDir: r.dir, url, token, configDir: path.join(tmp, 'cfg'), autoAnswer: true,
      loadSettings: async () => ({ command }),
    })),
  });
  cleanups.push(async () => { await server.close(); session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const call = (method: string, route: string, body?: unknown, token: string | null = server.token) => fetch(`${server.url}${route}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
  });
  return { session, server, call, runner: () => runner! };
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('timed out waiting');
};

test('every route needs the token', async () => {
  const { call } = await setup(fake('1'));
  for (const [m, r] of [['GET', '/api/agent'], ['POST', '/api/agent/run'], ['POST', '/api/agent/stop']]) {
    expect((await call(m!, r!, m === 'GET' ? undefined : {}, null)).status).toBe(401);
  }
});

test('the agent token opens /mcp but no /api route', async () => {
  const { call, server } = await setup(fake('1'));
  expect(server.agentToken).not.toBe(server.token);
  for (const [m, r] of [['GET', '/api/agent'], ['POST', '/api/agent/run'], ['POST', '/api/questions'], ['GET', '/api/view']]) {
    expect((await call(m!, r!, m === 'GET' ? undefined : { test: true }, server.agentToken)).status, r).toBe(401);
  }
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  const mcp = await fetch(`${server.url}/mcp`, {
    method: 'POST', body: JSON.stringify(init),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', Authorization: `Bearer ${server.agentToken}` },
  });
  expect(mcp.status).toBe(200);
});

test('GET lists the six jobs and the default command', async () => {
  const { call } = await setup(fake('1'));
  const body = (await (await call('GET', '/api/agent')).json()) as { defaultCommand: string; command: string; jobs: unknown[]; state: AgentState };
  expect(body.jobs).toHaveLength(6);
  expect(body.defaultCommand).toBe(DEFAULT_COMMAND);
  expect(body.command).toBe(DEFAULT_COMMAND);
  expect((body as unknown as { settingsPath: string }).settingsPath).toBe(path.join(process.env.REVIEW_CANVAS_HOME!, 'agent.json'));
  expect(body.state.running).toBeNull();
});

test('the page cannot change the agent command', async () => {
  const { call } = await setup(fake('1'));
  expect((await call('POST', '/api/agent/command', { command: 'echo {prompt}' })).status).toBe(404);
});

test('POST run validates its body', async () => {
  const { call } = await setup(fake('1'));
  for (const b of [{ jobs: [] }, { jobs: ['nope'] }, {}, { jobs: 'gaps' }, { test: false }, { describe: [] }, { describe: [1] }]) {
    expect((await call('POST', '/api/agent/run', b)).status).toBe(400);
  }
});

test('bad JSON is 400', async () => {
  const { server } = await setup(fake('1'));
  const res = await fetch(`${server.url}/api/agent/run`, { method: 'POST', body: '{', headers: { Authorization: `Bearer ${server.token}` } });
  expect(res.status).toBe(400);
});

test('too large a body is 413', async () => {
  const { server } = await setup(fake('1'));
  const res = await fetch(`${server.url}/api/agent/run`, {
    method: 'POST', body: JSON.stringify({ x: 'a'.repeat(2 * 1024 * 1024) }), headers: { Authorization: `Bearer ${server.token}` },
  });
  expect(res.status).toBe(413);
});

test('POST run starts a run; stop ends it', async () => {
  const { call } = await setup(fake(HANG));
  const res = await call('POST', '/api/agent/run', { jobs: ['gaps'] });
  expect(res.status).toBe(200);
  expect(((await res.json()) as AgentState).running).not.toBeNull();
  const stopped = (await (await call('POST', '/api/agent/stop')).json()) as AgentState;
  expect(stopped.queued).toEqual([]);
  await until(async () => ((await (await call('GET', '/api/agent')).json()) as { state: AgentState }).state.running === null);
});

test('POST run with describe starts a describe run', async () => {
  const { call } = await setup(fake(HANG));
  const s = (await (await call('POST', '/api/agent/run', { describe: ['file:f1.py'] })).json()) as AgentState;
  expect(s.running?.request).toEqual({ describe: ['file:f1.py'] });
  await call('POST', '/api/agent/stop');
});

test('a failing command gives a normal response, not a 500', async () => {
  const { call } = await setup('definitely-not-a-program-xyz');
  expect((await call('POST', '/api/agent/run', { test: true })).status).toBe(200);
  await until(async () => ((await (await call('GET', '/api/agent')).json()) as { state: AgentState }).state.last !== null);
  const s = ((await (await call('GET', '/api/agent')).json()) as { state: AgentState }).state;
  expect(s.last?.error).toBe('command not found: definitely-not-a-program-xyz');
  expect((await call('GET', '/health')).status).toBe(200);
});

test('POST /api/questions starts an auto-answer run', async () => {
  const { call, runner } = await setup(fake(HANG));
  const q = (await (await call('POST', '/api/questions', { target: 'f1.py', text: 'why?' })).json()) as { id: number };
  const s = runner().state();
  expect(s.running?.request).toEqual({ questions: [q.id] });
});

test('/api/events streams an agent frame after a run starts', async () => {
  const { server, call } = await setup(fake(HANG));
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/events`, { headers: { Authorization: `Bearer ${server.token}` }, signal: ctl.signal });
  const reader = res.body!.getReader();
  await call('POST', '/api/agent/run', { jobs: ['gaps'] });
  let text = '';
  const dec = new TextDecoder();
  for (let i = 0; i < 20 && !text.includes('event: agent'); i++) text += dec.decode((await reader.read()).value);
  ctl.abort();
  expect(text).toContain('event: agent');
});

test('server.close() leaves no child alive', async () => {
  const { server, call, runner } = await setup(fake(HANG));
  await call('POST', '/api/agent/run', { jobs: ['gaps'] });
  await until(() => runner().state().log.length > 0);
  const pid = Number(runner().state().log[0]);
  expect(alive(pid)).toBe(true);
  await server.close();
  expect(alive(pid)).toBe(false);
});

test('without makeAgent the routes answer 503', async () => {
  const { call } = await setup(null);
  const res = await call('GET', '/api/agent');
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ error: 'agent not available' });
});
