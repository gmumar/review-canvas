import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test } from 'vitest';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const bin = path.resolve('bin/review-canvas.mjs');

test('serve + ask + list_pending, then SIGINT cleans up server.json', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-serve-'));
  const home = path.join(tmp, 'home');
  const env = { ...process.env, REVIEW_CANVAS_HOME: home, REVIEW_CANVAS_GH: '/usr/bin/false', REVIEW_CANVAS_NO_OPEN: '1' };
  const child = spawn(process.execPath, [bin, 'serve', 'feat-3', '--no-fetch', '--port', '0', '--repo', r.dir], { env });
  try {
    let out = '';
    const line = await new Promise<string>((resolve, reject) => {
      child.stdout.on('data', d => { out += d; const m = /MCP: (\S+)\/mcp\s+token: (\S+)/.exec(out); if (m) resolve(`${m[1]} ${m[2]}`); });
      child.once('exit', c => reject(new Error(`serve exited early (${c})`)));
    });
    const [url, token] = line.split(' ') as [string, string];
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const text = (res: unknown): string => ((res as { content: { text: string }[] }).content[0]!.text);
    const sym = /sym:[^"\\]*three[^"\\]*/.exec(text(await client.callTool({ name: 'search_symbols', arguments: { query: 'three' } })))?.[0];
    expect(sym).toBeTruthy();

    const ask = await promisify(execFile)(process.execPath, [bin, 'ask', sym!, 'why?', '--repo', r.dir], { env });
    expect(ask.stdout.trim()).toMatch(/^question:\d+$/);
    const pending = JSON.parse(text(await client.callTool({ name: 'list_pending', arguments: {} }))) as { questions: { id: number; target: string; text: string }[] };
    expect(pending.questions).toEqual([{ id: Number(ask.stdout.trim().slice('question:'.length)), target: sym, text: 'why?' }]);
    await client.close();

    const bad = await promisify(execFile)(process.execPath, [bin, 'ask', 'sym:nope', 'x', '--repo', r.dir], { env })
      .then(() => null, (e: { stderr: string }) => e);
    expect(bad?.stderr).toContain('unknown target');

    const info = path.join(home, (await fs.readdir(home))[0]!, 'server.json');
    await fs.access(info);
    const code = new Promise<number | null>(res => child.once('exit', res));
    child.kill('SIGINT');
    expect(await code).toBe(0);
    await expect(fs.access(info)).rejects.toThrow();
  } finally {
    child.kill('SIGKILL');
    await r.cleanup();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}, 90000);

test('serve shutdown leaves a server.json that belongs to another pid', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-serve-'));
  const home = path.join(tmp, 'home');
  const env = { ...process.env, REVIEW_CANVAS_HOME: home, REVIEW_CANVAS_GH: '/usr/bin/false', REVIEW_CANVAS_NO_OPEN: '1' };
  const child = spawn(process.execPath, [bin, 'serve', 'feat-3', '--no-fetch', '--port', '0', '--repo', r.dir], { env });
  try {
    let out = '';
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', d => { out += d; if (/token: \S+/.test(out)) resolve(); });
      child.once('exit', c => reject(new Error(`serve exited early (${c})`)));
    });
    const info = path.join(home, (await fs.readdir(home))[0]!, 'server.json');
    const mine = JSON.parse(await fs.readFile(info, 'utf8')) as { pid: number };
    expect(mine.pid).toBe(child.pid);
    await fs.writeFile(info, JSON.stringify({ ...mine, pid: mine.pid + 1 }));
    const code = new Promise<number | null>(res => child.once('exit', res));
    child.kill('SIGINT');
    expect(await code).toBe(0);
    await fs.access(info);
  } finally {
    child.kill('SIGKILL');
    await r.cleanup();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}, 90000);

test('serve prints the open link with the token, serves a page without it, and /api/view returns nodes', async () => {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-serve-'));
  const env = { ...process.env, REVIEW_CANVAS_HOME: path.join(tmp, 'home'), REVIEW_CANVAS_GH: '/usr/bin/false', REVIEW_CANVAS_NO_OPEN: '1' };
  const child = spawn(process.execPath, [bin, 'serve', 'feat-3', '--no-fetch', '--port', '0', '--repo', r.dir], { env });
  try {
    let out = '';
    const [url, token] = await new Promise<[string, string]>((resolve, reject) => {
      child.stdout.on('data', d => {
        out += d;
        const m = /token: (\S+)[\s\S]*review-canvas: open (http:\/\/127\.0\.0\.1:\d+)\/\?token=(\S+)\n/.exec(out);
        if (m) expect(m[3]).toBe(m[1]);
        if (m) resolve([m[2]!, m[1]!]);
      });
      child.once('exit', c => reject(new Error(`serve exited early (${c})`)));
    });
    expect(out).toContain('review-canvas: open http://127.0.0.1:');
    const page = await (await fetch(`${url}/`)).text();
    expect(page).not.toContain(token);
    expect(page).not.toContain('rc-token');
    const view = await fetch(`${url}/api/view`, { headers: { Authorization: `Bearer ${token}` } });
    expect(view.status).toBe(200);
    const body = await view.json() as { nodes: unknown[] };
    expect(body.nodes.length).toBeGreaterThan(0);
    expect((await fetch(`${url}/api/view`)).status).toBe(401);
  } finally {
    child.kill('SIGKILL');
    await r.cleanup();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}, 90000);

test('serve runs the opener unless --no-open is given', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-serve-'));
  const stubs = path.join(tmp, 'bin');
  await fs.mkdir(stubs);
  const marker = path.join(tmp, 'opened');
  for (const name of ['open', 'xdg-open', 'explorer.exe']) {
    const f = path.join(stubs, name);
    await fs.writeFile(f, `#!/bin/sh\necho "$1" >> "${marker}"\n`);
    await fs.chmod(f, 0o755);
  }
  const run = async (extra: string[]): Promise<void> => {
    const { repo: r } = await makeThreeLayerStack();
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${stubs}:${process.env.PATH}`, REVIEW_CANVAS_HOME: path.join(tmp, 'home'), REVIEW_CANVAS_GH: '/usr/bin/false' };
    delete env.REVIEW_CANVAS_NO_OPEN;
    const child = spawn(process.execPath, [bin, 'serve', 'feat-3', '--no-fetch', '--port', '0', '--repo', r.dir, ...extra], { env });
    try {
      let out = '';
      await new Promise<void>((resolve, reject) => {
        child.stdout.on('data', d => { out += d; if (/review-canvas: open \S+\n/.test(out)) resolve(); });
        child.once('exit', c => reject(new Error(`serve exited early (${c})`)));
      });
      await new Promise(res => setTimeout(res, 500));
    } finally {
      child.kill('SIGKILL');
      await r.cleanup();
    }
  };
  try {
    await run(['--no-open']);
    await expect(fs.access(marker)).rejects.toThrow();
    await run([]);
    expect((await fs.readFile(marker, 'utf8')).trim()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]{32}$/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}, 90000);
