import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { registerHiddenRoute } from '../../src/server/hidden-route.ts';
import { startServer } from '../../src/server/http.ts';
import { openSession } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

registerHiddenRoute();
const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-h-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const open = async () => {
    const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
    const server = await startServer(session);
    return { session, server };
  };
  const first = await open();
  cleanups.push(async () => { await first.server.close(); first.session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const call = (url: string, token: string | null, method: string, body?: unknown) => fetch(`${url}/api/hidden`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { 'content-type': 'application/json', ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
  });
  return { ...first, open, call };
}

test('needs the token', async () => {
  const { server, call } = await setup();
  expect((await call(server.url, null, 'GET')).status).toBe(401);
  expect((await call(server.url, null, 'POST', { hidden: {} })).status).toBe(401);
});

test('starts empty, saves, and survives a server restart', async () => {
  const { server, call, open } = await setup();
  expect(await (await call(server.url, server.token, 'GET')).json()).toEqual({ hidden: {} });
  expect((await call(server.url, server.token, 'POST', { hidden: { 'dir:tests': 'tests' } })).status).toBe(200);
  const again = await open();
  cleanups.unshift(async () => { await again.server.close(); again.session.close(); });
  expect(await (await call(again.server.url, again.server.token, 'GET')).json()).toEqual({ hidden: { 'dir:tests': 'tests' } });
});

test('rejects bad bodies', async () => {
  const { server, call } = await setup();
  for (const body of [{}, { hidden: [] }, { hidden: { a: 5 } }, { hidden: { '': 'x' } }]) {
    expect((await call(server.url, server.token, 'POST', body)).status).toBe(400);
  }
  const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`id${i}`, 'x']));
  expect((await call(server.url, server.token, 'POST', { hidden: many })).status).toBe(400);
});
