import { DEFAULT_COMMAND } from '../agent/command.ts';
import { JOB_KINDS, listJobs, type JobInfo, type JobKind, type RunRequest } from '../agent/jobs.ts';
import type { AgentState } from '../agent/runner.ts';
import { loadAgentSettings, saveAgentSettings } from '../agent/settings.ts';
import { addRoute, type RouteContext } from './http.ts';
import { BodyTooLargeError, readJson, sendJson } from './util.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface AgentDto { command: string; defaultCommand: string; jobs: JobInfo[]; state: AgentState }

let registered = false;

async function dto(ctx: RouteContext): Promise<AgentDto> {
  return {
    command: (await loadAgentSettings()).command, defaultCommand: DEFAULT_COMMAND,
    jobs: listJobs(ctx.session), state: ctx.agent!.state(),
  };
}

/** Reads a JSON body, answering 413 or 400 itself. Returns undefined when it has answered. */
async function body(req: IncomingMessage, res: ServerResponse): Promise<unknown | undefined> {
  try { return (await readJson(req)) ?? {}; } catch (err) {
    if (err instanceof BodyTooLargeError) sendJson(res, 413, { error: 'body too large' });
    else sendJson(res, 400, { error: 'invalid JSON body' });
    return undefined;
  }
}

function parseRun(v: unknown): RunRequest | string {
  const b = v as { jobs?: unknown; test?: unknown; describe?: unknown } | null;
  if (b?.test === true) return { test: true };
  if (Array.isArray(b?.describe)) {
    const ids = b.describe as unknown[];
    if (ids.length === 0 || !ids.every(i => typeof i === 'string' && i.length > 0)) return 'describe must be a non-empty list of node ids';
    return { describe: [...new Set(ids as string[])] };
  }
  if (!Array.isArray(b?.jobs)) return 'body must be {jobs: [...]}, {describe: [...]} or {test: true}';
  const jobs = b.jobs as unknown[];
  if (jobs.length === 0) return 'jobs must not be empty';
  const bad = jobs.find(j => !JOB_KINDS.includes(j as JobKind));
  if (bad !== undefined) return `unknown job: ${String(bad)}`;
  return { jobs: [...new Set(jobs as JobKind[])] };
}

/** /api/agent routes. Idempotent. */
export function registerAgentRoutes(): void {
  if (registered) return;
  registered = true;
  const guard = (h: (req: IncomingMessage, res: ServerResponse, ctx: RouteContext) => Promise<void> | void) =>
    async (req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> => {
      if (!ctx.agent) return sendJson(res, 503, { error: 'agent not available' });
      await h(req, res, ctx);
    };

  addRoute('GET', '/api/agent', guard(async (_req, res, ctx) => sendJson(res, 200, await dto(ctx))));

  addRoute('POST', '/api/agent/command', guard(async (req, res, ctx) => {
    const v = await body(req, res);
    if (v === undefined) return;
    const command = (v as { command?: unknown } | null)?.command;
    if (typeof command !== 'string') return sendJson(res, 400, { error: 'body must be {command: string}' });
    try { await saveAgentSettings({ command }); } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    sendJson(res, 200, await dto(ctx));
  }));

  addRoute('POST', '/api/agent/run', guard(async (req, res, ctx) => {
    const v = await body(req, res);
    if (v === undefined) return;
    const parsed = parseRun(v);
    if (typeof parsed === 'string') return sendJson(res, 400, { error: parsed });
    sendJson(res, 200, ctx.agent!.run(parsed));
  }));

  addRoute('POST', '/api/agent/stop', guard((_req, res, ctx) => sendJson(res, 200, ctx.agent!.stop())));
}
