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
  const env = { ...process.env, REVIEW_CANVAS_HOME: home, REVIEW_CANVAS_GH: '/usr/bin/false' };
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
