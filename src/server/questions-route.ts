import type { IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { addRoute } from './http.ts';

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** POST /api/questions {target, text} -> the Question. Until the UI exists this is how questions are asked. */
addRoute('POST', '/api/questions', async (req, res, ctx) => {
  const reply = (status: number, b: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(b));
  };
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  const a = Buffer.from(m?.[1] ?? '');
  const t = Buffer.from(ctx.token);
  if (!m || a.length !== t.length || !timingSafeEqual(a, t)) return reply(401, { error: 'missing or invalid bearer token' });
  let v: { target?: unknown; text?: unknown };
  try { v = (await body(req)) as typeof v; } catch { return reply(400, { error: 'invalid JSON body' }); }
  if (typeof v?.target !== 'string' || typeof v.text !== 'string' || !v.target || !v.text) {
    return reply(400, { error: 'body must be {target, text} strings' });
  }
  const raw = v.target;
  const target = raw.startsWith('sym:') || raw.startsWith('file:') ? raw : `file:${raw}`;
  const known = target.startsWith('sym:')
    ? ctx.session.head.symbols.has(target)
    : ctx.session.head.files.some(f => f.path === target.slice('file:'.length));
  if (!known) return reply(400, { error: `unknown target: ${raw}` });
  reply(200, ctx.session.ask(target, v.text));
});
