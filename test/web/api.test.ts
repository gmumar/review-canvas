import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';
import { api, ApiError, token } from '../../web/api.ts';
import { parseSse } from '../../web/events.ts';

afterEach(() => { vi.unstubAllGlobals(); });

function stubDom(tok: string | null) {
  vi.stubGlobal('document', {
    querySelector: (sel: string) => (sel === 'meta[name="rc-token"]' && tok !== null ? { getAttribute: () => tok } : null),
  });
}

test('api() sends the bearer token from the meta tag', async () => {
  stubDom('abc123');
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  expect(token()).toBe('abc123');
  expect(await api<{ ok: number }>('/api/stack')).toEqual({ ok: 1 });
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/stack');
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer abc123');
});

test('api() throws ApiError with the status', async () => {
  stubDom('abc123');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"x"}', { status: 401 })));
  const err = await api('/api/stack').catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).status).toBe(401);
});

test('the SSE parser splits events across chunk boundaries', () => {
  const p = parseSse();
  const got: { event: string; data: unknown }[] = [];
  const feed = (chunk: string) => { for (const e of p(chunk)) got.push(e); };
  feed(': open\n\nevent: annot');
  expect(got).toEqual([]);
  feed('ation\ndata: {"a":1}\n\nevent: question\nda');
  expect(got).toEqual([{ event: 'annotation', data: { a: 1 } }]);
  feed('ta: {"b":\ndata: 2}\n\n');
  expect(got).toEqual([{ event: 'annotation', data: { a: 1 } }, { event: 'question', data: { b: 2 } }]);
});

test('the SSE parser handles CRLF and ignores comments', () => {
  const p = parseSse();
  expect(p(': ping\r\n\r\nevent: selection\r\ndata: {"n":[]}\r\n\r\n')).toEqual([{ event: 'selection', data: { n: [] } }]);
});

test('built bundle is offline: no external URLs', async () => {
  const dist = path.resolve('dist/web');
  try { await readFile(path.join(dist, 'index.html')); } catch { execFileSync('node', ['scripts/build-web.mjs'], { stdio: 'pipe' }); }
  for (const f of ['app.js', 'index.html', 'app.css']) {
    const text = await readFile(path.join(dist, f), 'utf8');
    const urls = text.match(/https?:\/\/[^\s"'`)\\]+/g) ?? [];
    // XML/EMF namespace identifiers (ELK's metamodel) and React/React Flow/highlight.js warning text are strings the page never fetches.
    const inert = /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)|^http:\/\/www\.w3\.org\/|^https:\/\/react\.dev\/errors\/|^https:\/\/(reactflow\.dev|\$\{\w+\}flow\.dev)([/?]|$)|^http:\/\/www\.eclipse\.org\/(elk|emf)\/|^http:\/\/\/org\/eclipse\/|^https:\/\/github\.com\/highlightjs\/highlight\.js\/(issues|wiki)\/|^https?:\/\/$/;
    const external = urls.filter(u => !inert.test(u));
    expect(external, f).toEqual([]);
  }
});
