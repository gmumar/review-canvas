import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from '../mcp/server.ts';
import type { ReviewSession } from '../session/session.ts';

export interface RunningServer { url: string; token: string; port: number; address: string; close(): Promise<void> }

export interface RouteContext { session: ReviewSession; token: string; port: number }
export type RouteHandler = (req: IncomingMessage, res: ServerResponse, ctx: RouteContext) => Promise<void> | void;

/** Extra routes registered by other modules. Every server copies them when it starts; built-ins are per server. */
const extraRoutes = new Map<string, RouteHandler>();
const routeKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`;

/** Registers a handler for an exact method and path on servers started afterwards. Plan 4 extends the server through this. */
export function addRoute(method: string, path: string, handler: RouteHandler): void {
  extraRoutes.set(routeKey(method, path), handler);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function tokenOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? '');
  if (!m) return false;
  const a = Buffer.from(m[1]!);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function startServer(s: ReviewSession, opts: { port?: number; token?: string } = {}): Promise<RunningServer> {
  const token = opts.token ?? randomBytes(16).toString('hex');
  const transports = new Map<string, StreamableHTTPServerTransport>();
  let port = 0;

  const mcp = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!tokenOk(req.headers.authorization, token)) return send(res, 401, { error: 'missing or invalid bearer token' });
    let body: unknown;
    if (req.method === 'POST') {
      try { body = await readJson(req); } catch { return send(res, 400, { error: 'invalid JSON body' }); }
    }
    const sid = req.headers['mcp-session-id'];
    if (typeof sid === 'string') {
      const t = transports.get(sid);
      if (!t) return send(res, 404, { error: 'unknown MCP session' });
      return t.handleRequest(req, res, body);
    }
    if (req.method !== 'POST') return send(res, 400, { error: 'missing Mcp-Session-Id header' });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: id => { transports.set(id, transport); },
    });
    transport.onclose = () => { if (transport.sessionId) transports.delete(transport.sessionId); };
    await createMcpServer(s).connect(transport);
    await transport.handleRequest(req, res, body);
  };

  const routes = new Map<string, RouteHandler>(extraRoutes);
  routes.set(routeKey('GET', '/health'), (_req, res) => send(res, 200, { ok: true }));
  for (const m of ['POST', 'GET', 'DELETE']) routes.set(routeKey(m, '/mcp'), mcp);

  const http = createServer((req, res) => {
    void (async () => {
      const host = req.headers.host;
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, { error: 'bad Host header' });
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
        return send(res, 403, { error: 'bad Origin header' });
      }
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      const handler = routes.get(routeKey(req.method ?? 'GET', path));
      if (!handler) return send(res, 404, { error: 'not found' });
      await handler(req, res, { session: s, token, port });
    })().catch(err => {
      if (!res.headersSent) send(res, 500, { error: err instanceof Error ? err.message : String(err) });
      else res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  const bound = http.address() as AddressInfo;
  port = bound.port;

  return {
    url: `http://127.0.0.1:${port}`, token, port, address: bound.address,
    close: async () => {
      for (const t of [...transports.values()]) await t.close().catch(() => {});
      transports.clear();
      http.closeAllConnections();
      await new Promise<void>(resolve => http.close(() => resolve()));
    },
  };
}
