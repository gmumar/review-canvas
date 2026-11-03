import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addStatic, type RouteContext } from './http.ts';
import { sendJson } from './util.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/** Default location of the built web app: <repo>/dist/web. */
export const DEFAULT_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'web');

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

const escapeAttr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Serves the built web app as the fallback for GET requests no API route matches. `index.html` gets the bearer
 * token injected as a meta tag; it needs no token itself (a cross-origin page cannot read the response).
 */
export function registerStatic(distDir: string = DEFAULT_DIST): void {
  const root = resolve(distDir);
  addStatic(async (_req: IncomingMessage, res: ServerResponse, ctx: RouteContext) => {
    const notFound = (): void => sendJson(res, 404, { error: 'not found' });
    // The API owns /api: an unknown API path must never fall through to the HTML shell.
    if (ctx.url.pathname === '/api' || ctx.url.pathname.startsWith('/api/')) return notFound();
    let pathname: string;
    try { pathname = decodeURIComponent(ctx.url.pathname); } catch { return notFound(); }
    if (pathname.includes('\0')) return notFound();
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = resolve(join(root, rel));
    if (!file.startsWith(root + sep)) return notFound();
    let data: Buffer;
    try { data = await readFile(file); } catch { return notFound(); }
    const type = TYPES[extname(file).toLowerCase()];
    if (type === undefined) return notFound();
    if (rel === 'index.html') {
      const source = data.toString('utf8');
      if (!source.includes('</head>')) return sendJson(res, 500, { error: 'index.html has no </head>' });
      const meta = `<meta name="rc-token" content="${escapeAttr(ctx.token)}">`;
      // A function replacer: '$' in the token must not be read as a replacement pattern.
      const html = source.replace('</head>', () => `${meta}</head>`);
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP });
      return void res.end(html);
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(data);
  });
}
