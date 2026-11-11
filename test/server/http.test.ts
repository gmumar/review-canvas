import * as fs from 'node:fs/promises';
import { request } from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, expect, test } from 'vitest';
import { readServerInfo, writeServerInfo } from '../../src/server/info.ts';
import { startServer } from '../../src/server/http.ts';
import { openSession } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-http-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return { r, server };
}

/** Raw request so we can set Host and Origin freely. */
function raw(port: number, p: string, headers: Record<string, string>, method = 'POST'): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: p, method, headers }, res => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', reject);
    req.end('{}');
  });
}

test('client with bearer token can call get_stack', async () => {
  const { server } = await setup();
  const client = new Client({ name: 'test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${server.token}` } },
  });
  await client.connect(transport);
  const res = await client.callTool({ name: 'get_stack', arguments: {} });
  const json = JSON.parse((res.content as { text: string }[])[0]!.text);
  expect(json.layers).toHaveLength(3);
  await client.close();
}, 60000);

test('token is 32 hex chars', async () => {
  const { server } = await setup();
  expect(server.token).toMatch(/^[0-9a-f]{32}$/);
}, 60000);

test('rejects missing or wrong token, bad Origin, bad Host; health is open', async () => {
  const { server } = await setup();
  const ok = { Host: `127.0.0.1:${server.port}`, 'content-type': 'application/json' };
  expect(await raw(server.port, '/mcp', ok)).toBe(401);
  expect(await raw(server.port, '/mcp', { ...ok, Authorization: 'Bearer nope' })).toBe(401);
  const auth = { ...ok, Authorization: `Bearer ${server.token}` };
  expect(await raw(server.port, '/mcp', { ...auth, Origin: 'http://evil.example' })).toBe(403);
  expect(await raw(server.port, '/mcp', { ...auth, Host: 'evil.example' })).toBe(403);
  expect(await raw(server.port, '/health', ok, 'GET')).toBe(200);
  const res = await fetch(`${server.url}/health`);
  expect(await res.json()).toEqual({ ok: true });
}, 60000);

test('listens on 127.0.0.1 only', async () => {
  const { server } = await setup();
  expect(server.address).toBe('127.0.0.1');
  expect((await fetch(`${server.url}/health`)).status).toBe(200);
}, 60000);

test('writeServerInfo / readServerInfo round-trip with mode 0600', async () => {
  const { r } = await setup();
  const info = { url: 'http://127.0.0.1:1', token: 'abc', pid: 42 };
  const file = await writeServerInfo(r.dir, info);
  expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  expect(await readServerInfo(r.dir)).toEqual(info);
}, 60000);

test('two servers in one process answer only their own token', async () => {
  const { r, server: a } = await setup();
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const b = await startServer(session);
  cleanups.push(async () => { await b.close(); session.close(); });
  const h = (to: { port: number }, as: { token: string }) => ({ Host: `127.0.0.1:${to.port}`, 'content-type': 'application/json', Authorization: `Bearer ${as.token}` });
  expect(await raw(a.port, '/mcp', h(a, b))).toBe(401);
  expect(await raw(b.port, '/mcp', h(b, a))).toBe(401);
  expect(await raw(a.port, '/mcp', h(a, a))).not.toBe(401);
  expect(await raw(b.port, '/mcp', h(b, b))).not.toBe(401);
}, 60000);

test('wildcard routes get params.rest, late routes work, auth:false skips the token', async () => {
  const { server } = await setup();
  const { addRoute } = await import('../../src/server/http.ts');
  const { sendJson } = await import('../../src/server/util.ts');
  addRoute('GET', '/t-wild/*', (_req, res, ctx) => sendJson(res, 200, { rest: ctx.params.rest }));
  addRoute('GET', '/t-wild/exact', (_req, res) => sendJson(res, 200, { exact: true }));
  addRoute('GET', '/t-open', (_req, res) => sendJson(res, 200, { open: true }), { auth: false });
  const auth = { Authorization: `Bearer ${server.token}` };
  const r1 = await fetch(`${server.url}/t-wild/a/b`, { headers: auth });
  expect(await r1.json()).toEqual({ rest: 'a/b' });
  expect(await (await fetch(`${server.url}/t-wild/exact`, { headers: auth })).json()).toEqual({ exact: true });
  const r2 = await fetch(`${server.url}/t-wild/a`);
  expect(r2.status).toBe(401);
  expect(await r2.json()).toEqual({ error: 'unauthorised' });
  expect(await (await fetch(`${server.url}/t-open`)).json()).toEqual({ open: true });
});

test('readJson throws body too large over the limit', async () => {
  const { readJson } = await import('../../src/server/util.ts');
  const { Readable } = await import('node:stream');
  const req = Readable.from([Buffer.alloc(20, 'a')]) as never;
  await expect(readJson(req, 10)).rejects.toThrow('body too large');
});

test('startServer closes its listener when makeAgent throws', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-http-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  cleanups.push(async () => { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  let url = '';
  await expect(startServer(session, { makeAgent: (info) => { url = info.url; throw new Error('boom'); } })).rejects.toThrow('boom');
  await expect(fetch(`${url}/api/agent`)).rejects.toThrow();
});
