import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { AgentRunner } from '../agent/runner.ts';
import { createMcpServer } from '../mcp/server.ts';
import type { ReviewSession } from '../session/session.ts';
import { createCompareState, type CompareHost, type CompareState } from './compare.ts';
import { authorized, BodyTooLargeError, readJson, sendJson } from './util.ts';

export interface RunningServer {
  /** `token` opens everything (the page, /api/* and /mcp). `agentToken` opens /mcp only: it is what the agent gets. */
  url: string; token: string; agentToken: string; port: number; address: string; close(): Promise<void>;
  /** The live session: it changes when the reviewer picks another comparison. */
  readonly session: ReviewSession;
  /** Swaps in a new session: closes MCP clients and the agent of the old one, tells pages, then closes the old session. */
  setSession(next: ReviewSession): Promise<void>;
}

export interface RouteContext {
  session: ReviewSession; token: string; port: number; agent: AgentRunner | null; params: { rest?: string }; url: URL;
  compare: CompareState | null; swap(next: ReviewSession): Promise<void>;
}
export type RouteHandler = (req: IncomingMessage, res: ServerResponse, ctx: RouteContext) => Promise<void> | void;

interface Route { handler: RouteHandler; auth: boolean }

/** Routes registered by other modules. Looked up live on every request, so late additions work. */
const extraExact = new Map<string, Route>();
const extraPrefix = new Map<string, Map<string, Route>>(); // method -> prefix (without '/*') -> route
let staticHandler: RouteHandler | null = null;

/**
 * Registers a handler for a method and path. A pattern ending in `/*` matches everything below it (the rest is
 * ctx.params.rest). Exact matches win over prefixes, and the longest prefix wins. `auth` defaults to true.
 */
export function addRoute(method: string, pattern: string, handler: RouteHandler, opts: { auth?: boolean } = {}): void {
  const route: Route = { handler, auth: opts.auth ?? true };
  const m = method.toUpperCase();
  if (pattern.endsWith('/*')) {
    const byMethod = extraPrefix.get(m) ?? new Map<string, Route>();
    byMethod.set(pattern.slice(0, -2), route);
    extraPrefix.set(m, byMethod);
  } else extraExact.set(`${m} ${pattern}`, route);
}

/** Fallback for GET requests no route matches (the web app's static files). */
export function addStatic(handler: RouteHandler): void {
  staticHandler = handler;
}

const send = sendJson;

/** Open MCP sessions are capped; an idle one is closed after MCP_IDLE_MS. */
const MAX_MCP_SESSIONS = 32;
const MCP_IDLE_MS = 30 * 60_000;

function lookup(local: Map<string, Route>, method: string, path: string): { route: Route; rest?: string } | null {
  const exact = local.get(`${method} ${path}`) ?? extraExact.get(`${method} ${path}`);
  if (exact) return { route: exact };
  const prefixes = extraPrefix.get(method);
  if (!prefixes) return null;
  let best: string | null = null;
  for (const prefix of prefixes.keys()) {
    if (path.startsWith(`${prefix}/`) && (best === null || prefix.length > best.length)) best = prefix;
  }
  return best === null ? null : { route: prefixes.get(best)!, rest: path.slice(best.length + 1) };
}

export async function startServer(s: ReviewSession, opts: {
  port?: number; token?: string;
  /** Builds the agent. Its `token` is the MCP-only agent token, never the full one. */
  makeAgent?: (info: { url: string; token: string; session: ReviewSession }) => AgentRunner;
  /** MCP sessions idle this long are closed (default 30 minutes). */
  mcpIdleMs?: number;
  /** Lets the reviewer pick what to compare in the app (the /api/compare routes). */
  compare?: CompareHost;
} = {}): Promise<RunningServer> {
  let session = s;
  const compare = opts.compare ? createCompareState(opts.compare) : null;
  const token = opts.token ?? randomBytes(16).toString('hex');
  // A separate token for the agent: a prompt-injected agent that leaks it can reach /mcp, but not /api/* (which
  // runs the agent and switches comparisons).
  let agentToken = randomBytes(16).toString('hex');
  while (agentToken === token) agentToken = randomBytes(16).toString('hex');
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const lastUsed = new Map<string, number>();
  const idleMs = opts.mcpIdleMs ?? MCP_IDLE_MS;
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, at] of lastUsed) {
      if (now - at > idleMs) void transports.get(id)?.close().catch(() => {});
    }
  }, Math.min(idleMs, 60_000));
  sweep.unref();
  let port = 0;
  let agent: AgentRunner | null = null;
  let makeUrl = '';

  async function swap(next: ReviewSession): Promise<void> {
    const old = session;
    for (const t of [...transports.values()]) await t.close().catch(() => {});
    transports.clear();
    await agent?.close().catch(() => {});
    session = next;
    agent = opts.makeAgent?.({ url: makeUrl, token: agentToken, session: next }) ?? null;
    old.events.emit('compare', { state: 'done' });
    old.close();
  }

  const mcp = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!authorized(req, token) && !authorized(req, agentToken)) return send(res, 401, { error: 'missing or invalid bearer token' });
    let body: unknown;
    if (req.method === 'POST') {
      try { body = await readJson(req); } catch (err) { return err instanceof BodyTooLargeError ? send(res, 413, { error: 'body too large' }) : send(res, 400, { error: 'invalid JSON body' }); }
    }
    const sid = req.headers['mcp-session-id'];
    if (typeof sid === 'string') {
      const t = transports.get(sid);
      if (!t) return send(res, 404, { error: 'unknown MCP session' });
      lastUsed.set(sid, Date.now());
      return t.handleRequest(req, res, body);
    }
    if (req.method !== 'POST') return send(res, 400, { error: 'missing Mcp-Session-Id header' });
    if (transports.size >= MAX_MCP_SESSIONS) return send(res, 503, { error: 'too many MCP sessions' });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: id => { transports.set(id, transport); lastUsed.set(id, Date.now()); },
    });
    transport.onclose = () => { if (transport.sessionId) { transports.delete(transport.sessionId); lastUsed.delete(transport.sessionId); } };
    await createMcpServer(session).connect(transport);
    await transport.handleRequest(req, res, body);
  };

  // Built-ins are per server. /mcp checks the token itself.
  const routes = new Map<string, Route>();
  routes.set('GET /health', { handler: (_req, res) => send(res, 200, { ok: true }), auth: false });
  for (const m of ['POST', 'GET', 'DELETE']) routes.set(`${m} /mcp`, { handler: mcp, auth: false });

  // Read live on every request, so a swapped session or agent is seen at once.
  const ctx = (params: { rest?: string }, url: URL): RouteContext => ({ session, token, port, agent, params, url, compare, swap });

  const http = createServer((req, res) => {
    void (async () => {
      const host = req.headers.host;
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, { error: 'bad Host header' });
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
        return send(res, 403, { error: 'bad Origin header' });
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = (req.method ?? 'GET').toUpperCase();
      const found = lookup(routes, method, url.pathname);
      if (!found) {
        if (method === 'GET' && staticHandler) return void (await staticHandler(req, res, ctx({}, url)));
        return send(res, 404, { error: 'not found' });
      }
      if (found.route.auth && !authorized(req, token)) return send(res, 401, { error: 'unauthorised' });
      await found.route.handler(req, res, ctx(found.rest === undefined ? {} : { rest: found.rest }, url));
    })().catch(err => {
      // The detail goes to this terminal only: it can hold paths and git output.
      console.error(`review-canvas: ${req.method} ${req.url}: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) send(res, 500, { error: 'internal error (details in the review-canvas terminal)' });
      else res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  const bound = http.address() as AddressInfo;
  port = bound.port;
  const url = `http://127.0.0.1:${port}`;
  makeUrl = url;
  try {
    agent = opts.makeAgent?.({ url, token: agentToken, session }) ?? null;
  } catch (err) {
    clearInterval(sweep);
    http.closeAllConnections();
    await new Promise<void>(resolve => http.close(() => resolve()));
    throw err;
  }

  return {
    url, token, agentToken, port, address: bound.address,
    get session() { return session; },
    setSession: swap,
    close: async () => {
      clearInterval(sweep);
      await agent?.close().catch(() => {});
      for (const t of [...transports.values()]) await t.close().catch(() => {});
      transports.clear();
      http.closeAllConnections();
      await new Promise<void>(resolve => http.close(() => resolve()));
    },
  };
}
