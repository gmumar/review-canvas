import * as fs from 'node:fs/promises';
import { request } from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { registerApi } from '../../src/server/api.ts';
import { startServer } from '../../src/server/http.ts';
import { registerStatic } from '../../src/server/static.ts';
import { openSession } from '../../src/session/session.ts';
import { makeRepo } from '../helpers/repo.ts';

registerApi();
const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup() {
  const r = await makeRepo();
  await r.write('m.py', 'def keep():\n    return 1\n');
  await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat-1');
  await r.write('m.py', 'def keep():\n    return 2\n');
  await r.commit('change');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-static-'));
  const dist = path.join(tmp, 'dist', 'web');
  await fs.mkdir(dist, { recursive: true });
  await fs.writeFile(path.join(dist, 'index.html'), '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>');
  await fs.writeFile(path.join(dist, 'app.js'), 'console.log(1)');
  await fs.writeFile(path.join(dist, 'app.css'), 'body{}');
  await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-1', fetch: false, gh: offlineGh });
  registerStatic(dist);
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return { server };
}

/** Raw request so the path is not normalised by the URL parser. */
function raw(port: number, rawPath: string, host = `127.0.0.1:${port}`): Promise<{ status: number; type: string; body: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: rawPath, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => { body += c.toString('utf8'); });
      res.on('end', () => resolve({ headers: res.headers, status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('GET / serves the shell with the token injected', async () => {
  const { server } = await setup();
  const res = await raw(server.port, '/');
  expect(res.status).toBe(200);
  expect(res.type).toContain('text/html');
  expect(res.body).toContain('<div id="root">');
  expect(res.body).toContain(`name="rc-token" content="${server.token}"`);
  expect(res.body.indexOf('rc-token')).toBeLessThan(res.body.indexOf('</head>'));
});

test('static files need no token and get a content type', async () => {
  const { server } = await setup();
  const js = await raw(server.port, '/app.js');
  expect(js.status).toBe(200);
  expect(js.type).toContain('text/javascript');
  expect((await raw(server.port, '/app.css')).type).toContain('text/css');
  expect((await raw(server.port, '/missing.js')).status).toBe(404);
});

test('path traversal is 404', async () => {
  const { server } = await setup();
  for (const p of ['/../package.json', '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/a/../../secret.txt', '/%00', '/app.js%00.txt']) {
    expect((await raw(server.port, p)).status, p).toBe(404);
  }
});

test('a wrong Host is 403', async () => {
  const { server } = await setup();
  expect((await raw(server.port, '/', 'evil.example:80')).status).toBe(403);
});

test('unknown /api paths are a JSON 404, never the shell', async () => {
  const { server } = await setup();
  for (const p of ['/api/nope', '/api/', '/api', '/api/stack/extra']) {
    const res = await raw(server.port, p);
    expect(res.status, p).toBe(404);
    expect(res.type).toContain('application/json');
    expect(res.body).not.toContain('<div id="root">');
  }
});

test('index.html carries a CSP without script-unsafe-inline; files get nosniff', async () => {
  const { server } = await setup();
  const html = await raw(server.port, '/');
  const csp = String(html.headers['content-security-policy']);
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toMatch(/script-src/);
  expect(csp).not.toMatch(/default-src[^;]*unsafe-inline/);
  expect(html.headers['x-content-type-options']).toBe('nosniff');
  expect((await raw(server.port, '/app.js')).headers['x-content-type-options']).toBe('nosniff');
});

test('the shell has no inline script', async () => {
  const real = await fs.readFile(path.resolve('web/index.html'), 'utf8');
  expect(real).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
});
