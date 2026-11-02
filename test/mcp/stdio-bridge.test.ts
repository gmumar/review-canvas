import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, expect, test, vi } from 'vitest';
import { bridgeStdio } from '../../src/mcp/stdio-bridge.ts';
import { writeServerInfo } from '../../src/server/info.ts';
import { startServer } from '../../src/server/http.ts';
import { openSession } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const bin = path.resolve('bin/review-canvas.mjs');
const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-bridge-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  cleanups.push(async () => { await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return { r, home: process.env.REVIEW_CANVAS_HOME };
}

test('listTools works through the stdio bridge', async () => {
  const { r, home } = await setup();
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); });
  await writeServerInfo(r.dir, { url: server.url, token: server.token, pid: process.pid });
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [bin, 'mcp', '--repo', r.dir],
    env: { ...process.env as Record<string, string>, REVIEW_CANVAS_HOME: home },
  }));
  const { tools } = await client.listTools();
  expect(tools.map(t => t.name)).toContain('get_stack');
  await client.close();
}, 60000);

test('mcp without a running server exits 1 with a clear error', async () => {
  const { r, home } = await setup();
  const err = await promisify(execFile)(process.execPath, [bin, 'mcp', '--repo', r.dir], { env: { ...process.env, REVIEW_CANVAS_HOME: home } })
    .then(() => null, (e: { code: number; stderr: string }) => e);
  expect(err?.code).toBe(1);
  expect(err?.stderr.trim()).toBe('error: no review-canvas server running in this repo; run review-canvas serve first');
}, 60000);

test('the bridge exits when stdin closes', async () => {
  const { r, home } = await setup();
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); });
  await writeServerInfo(r.dir, { url: server.url, token: server.token, pid: process.pid });
  const child = spawn(process.execPath, [bin, 'mcp', '--repo', r.dir], { env: { ...process.env, REVIEW_CANVAS_HOME: home } });
  try {
    const exited = new Promise<number | null>(res => child.once('exit', res));
    await new Promise(res => setTimeout(res, 1500));
    child.stdin.end();
    expect(await Promise.race([exited, new Promise(res => setTimeout(() => res('timeout'), 10000))])).toBe(0);
  } finally {
    child.kill('SIGKILL');
  }
}, 60000);

test('mcp run from a subfolder finds the server', async () => {
  const { r, home } = await setup();
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); });
  await writeServerInfo(r.dir, { url: server.url, token: server.token, pid: process.pid });
  await fs.mkdir(path.join(r.dir, 'sub'));
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [bin, 'mcp', '--repo', path.join(r.dir, 'sub')],
    env: { ...process.env as Record<string, string>, REVIEW_CANVAS_HOME: home },
  }));
  expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  await client.close();
}, 60000);

test('mcp reports a stale server.json when the pid is dead', async () => {
  const { r, home } = await setup();
  const dead = spawn(process.execPath, ['-e', '']);
  const pid = dead.pid!;
  await new Promise(res => dead.once('exit', res));
  await writeServerInfo(r.dir, { url: 'http://127.0.0.1:1', token: 't', pid });
  const err = await promisify(execFile)(process.execPath, [bin, 'mcp', '--repo', r.dir], { env: { ...process.env, REVIEW_CANVAS_HOME: home } })
    .then(() => null, (e: { code: number; stderr: string }) => e);
  expect(err?.code).toBe(1);
  expect(err?.stderr.trim()).toBe('error: review-canvas server in this repo is not running (stale server.json); run review-canvas serve');
}, 60000);

test('the bridge terminates the HTTP session before closing', async () => {
  const { r } = await setup();
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); });
  const order: string[] = [];
  const proto = StreamableHTTPClientTransport.prototype;
  const term = vi.spyOn(proto, 'terminateSession').mockImplementation(async () => { order.push('terminate'); });
  const close = vi.spyOn(proto, 'close').mockImplementation(async () => { order.push('close'); });
  try {
    const done = bridgeStdio({ url: server.url, token: server.token });
    await new Promise(res => setTimeout(res, 200));
    process.stdin.emit('end');
    await done;
  } finally {
    term.mockRestore();
    close.mockRestore();
  }
  expect(order.slice(0, 2)).toEqual(['terminate', 'close']);
}, 60000);
