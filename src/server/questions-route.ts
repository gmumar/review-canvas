import { addRoute } from './http.ts';
import { BodyTooLargeError, readJson, sendJson } from './util.ts';

let registered = false;

/** POST /api/questions {target, text} -> the Question. Idempotent. */
export function registerQuestionRoute(): void {
  if (registered) return;
  registered = true;
  addRoute('POST', '/api/questions', async (req, res, ctx) => {
    let v: { target?: unknown; text?: unknown };
    try { v = (await readJson(req)) as typeof v; } catch (err) { return err instanceof BodyTooLargeError ? sendJson(res, 413, { error: 'body too large' }) : sendJson(res, 400, { error: 'invalid JSON body' }); }
    if (typeof v?.target !== 'string' || typeof v.text !== 'string' || !v.target || !v.text) {
      return sendJson(res, 400, { error: 'body must be {target, text} strings' });
    }
    const raw = v.target;
    const target = raw.startsWith('sym:') || raw.startsWith('file:') ? raw : `file:${raw}`;
    const known = target.startsWith('sym:')
      ? ctx.session.head.symbols.has(target)
      : ctx.session.head.files.some(f => f.path === target.slice('file:'.length));
    if (!known) return sendJson(res, 400, { error: `unknown target: ${raw}` });
    sendJson(res, 200, ctx.session.ask(target, v.text));
  });
}
