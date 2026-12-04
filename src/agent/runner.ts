import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePrivateDirSync } from '../store/location.ts';
import type { ReviewSession } from '../session/session.ts';
import type { Annotation, Question } from '../annotations/store.ts';
import { fillCommand, hasPlaceholder, parseCommand } from './command.ts';
import { buildPrompt, sameRequest, type RunRequest } from './jobs.ts';
import { loadAgentSettings, type AgentSettings } from './settings.ts';

export interface RunRecord {
  id: number; request: RunRequest; startedAt: string; finishedAt: string | null;
  exitCode: number | null; ok: boolean | null; error: string | null; wrote: number; stopped: boolean;
}
export interface AgentState { running: RunRecord | null; queued: RunRequest[]; last: RunRecord | null; log: string[] }
export interface RunnerOptions {
  /** `token` is the MCP-only agent token: it is handed to the agent, so it must not open /api/*. */
  session: ReviewSession; repoDir: string; url: string; token: string; configDir: string;
  loadSettings?: () => Promise<AgentSettings>; maxRunMs?: number; killGraceMs?: number; autoAnswer?: boolean;
}

const MAX_LOG_LINES = 200;
const MAX_LINE_CHARS = 2000;
const EMIT_INTERVAL_MS = 250;
const DEFAULT_MAX_RUN_MS = 20 * 60_000;
const DEFAULT_KILL_GRACE_MS = 5000;
const CLOSE_WAIT_MS = 500;
const GROUPS = process.platform !== 'win32';

/** Environment variables the agent sees: what a CLI needs to start, sign in and reach its API. Nothing else is passed. */
const AGENT_ENV = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'TERM', 'TZ', 'COLORTERM',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  // Windows
  'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH',
]);
const AGENT_ENV_PREFIXES = ['LC_', 'XDG_', 'ANTHROPIC_', 'CLAUDE_'];

/** The agent's environment: the allowlist above plus `extra` names from agent.json, then the MCP url and token. */
export function agentEnv(extra: readonly string[], add: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const wanted = new Set(extra);
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (AGENT_ENV.has(k) || wanted.has(k) || AGENT_ENV_PREFIXES.some(p => k.startsWith(p))) env[k] = v;
  }
  return { ...env, ...add };
}

interface Current {
  record: RunRecord;
  child: ChildProcess | null;
  stopRequested: boolean;
  timedOut: boolean;
  finish: (error: string | null, exitCode: number | null) => void;
  done: Promise<void>;
  terminate: () => void;
}

export class AgentRunner {
  private readonly o: RunnerOptions;
  private readonly maxRunMs: number;
  private readonly killGraceMs: number;
  private nextId = 1;
  private current: Current | null = null;
  private queued: RunRequest[] = [];
  private last: RunRecord | null = null;
  private log: string[] = [];
  private closed = false;
  private baselineId = 0;
  private lastEmitAt = 0;
  private emitTimer: NodeJS.Timeout | null = null;

  private readonly onAnnotation = (a: Annotation): void => {
    // Only new annotations count: a status change re-emits an older one.
    if (this.current && a.author === 'agent' && a.id > this.baselineId) { this.current.record.wrote++; this.emitSoon(); }
  };
  private readonly onQuestion = (q: Question): void => { this.run({ questions: [q.id] }); };

  constructor(o: RunnerOptions) {
    this.o = o;
    this.maxRunMs = o.maxRunMs ?? DEFAULT_MAX_RUN_MS;
    this.killGraceMs = o.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    o.session.events.on('annotation', this.onAnnotation);
    if (o.autoAnswer) o.session.events.on('question', this.onQuestion);
  }

  /**
   * A private folder for one run: it holds that run's mcp.json and is the agent's working directory, so the agent
   * does not pick up the reviewed repo's own CLAUDE.md, .claude/ or .mcp.json. Removed when the run ends.
   */
  private makeRunDir(): { dir: string; mcpConfig: string } {
    ensurePrivateDirSync(this.o.configDir);
    const dir = mkdtempSync(join(this.o.configDir, 'run-'));
    if (GROUPS) chmodSync(dir, 0o700);
    const mcpConfig = join(dir, 'mcp.json');
    const config = {
      mcpServers: {
        'review-canvas': {
          type: 'http', url: `${this.o.url}/mcp`, headers: { Authorization: `Bearer ${this.o.token}` },
        },
      },
    };
    writeFileSync(mcpConfig, JSON.stringify(config), { mode: 0o600 });
    chmodSync(mcpConfig, 0o600);
    return { dir, mcpConfig };
  }

  state(): AgentState {
    return {
      running: this.current ? { ...this.current.record } : null,
      queued: this.queued.map(r => structuredClone(r)),
      last: this.last ? { ...this.last } : null,
      log: [...this.log],
    };
  }

  run(req: RunRequest): AgentState {
    if (this.closed) return this.state();
    if (!this.current) {
      this.start(structuredClone(req));
      return this.state();
    }
    if ('questions' in req) {
      const queuedQ = this.queued.find((q): q is { questions: number[] } => 'questions' in q);
      if (queuedQ) queuedQ.questions = [...new Set([...queuedQ.questions, ...req.questions])];
      else this.queued.push({ questions: [...new Set(req.questions)] });
    } else if ('describe' in req) {
      const queuedD = this.queued.find((q): q is { describe: string[] } => 'describe' in q);
      if (queuedD) queuedD.describe = [...new Set([...queuedD.describe, ...req.describe])];
      else this.queued.push({ describe: [...new Set(req.describe)] });
    } else if (!this.queued.some(q => sameRequest(q, req))) {
      this.queued.push(structuredClone(req));
    }
    this.emitNow();
    return this.state();
  }

  /** Stops the running job and drops anything queued. */
  stop(): AgentState {
    this.queued = [];
    if (this.current) {
      this.current.stopRequested = true;
      this.current.terminate();
    }
    this.emitNow();
    return this.state();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.o.session.events.off('annotation', this.onAnnotation);
    this.o.session.events.off('question', this.onQuestion);
    this.queued = [];
    const cur = this.current;
    if (cur) {
      cur.stopRequested = true;
      cur.terminate();
      await cur.done;
    }
    if (this.emitTimer) { clearTimeout(this.emitTimer); this.emitTimer = null; }
  }

  // ---- emitting ----

  private emitNow(): void {
    if (this.emitTimer) { clearTimeout(this.emitTimer); this.emitTimer = null; }
    this.lastEmitAt = Date.now();
    this.o.session.events.emit('agent', this.state());
  }

  private emitSoon(): void {
    if (this.emitTimer) return;
    const wait = this.lastEmitAt + EMIT_INTERVAL_MS - Date.now();
    if (wait <= 0) { this.emitNow(); return; }
    this.emitTimer = setTimeout(() => { this.emitTimer = null; this.emitNow(); }, wait);
  }

  // ---- running ----

  private start(req: RunRequest): void {
    const record: RunRecord = {
      id: this.nextId++, request: req, startedAt: new Date().toISOString(), finishedAt: null,
      exitCode: null, ok: null, error: null, wrote: 0, stopped: false,
    };
    this.baselineId = this.o.session.annotations.list().reduce((m, a) => Math.max(m, a.id), 0);
    this.log = [];
    this.carry = { out: '', err: '' };
    let finishFn!: (error: string | null, exitCode: number | null) => void;
    let resolveDone!: () => void;
    const done = new Promise<void>(r => { resolveDone = r; });
    let finished = false;
    const cur: Current = {
      record, child: null, stopRequested: false, timedOut: false, done,
      finish: (error, exitCode) => finishFn(error, exitCode),
      terminate: () => this.terminate(cur),
    };
    finishFn = (error, exitCode) => {
      if (finished) return;
      finished = true;
      this.flushCarry(cur);
      if (cur.stopRequested) error = 'stopped';
      else if (cur.timedOut) error = `timed out after ${Math.round(this.maxRunMs / 60_000)} minutes`;
      record.finishedAt = new Date().toISOString();
      record.exitCode = exitCode;
      record.stopped = cur.stopRequested;
      record.error = error;
      record.ok = error === null;
      this.last = record;
      this.current = null;
      resolveDone();
      const next = this.queued.shift();
      if (next && !this.closed) this.start(next);
      else this.emitNow();
    };
    this.current = cur;
    this.emitNow();
    void this.execute(cur, req);
  }

  private carry = { out: '', err: '' };

  private flushCarry(_cur: Current): void {
    if (this.carry.out) this.pushLine(this.carry.out);
    if (this.carry.err) this.pushLine(`! ${this.carry.err}`);
    this.carry = { out: '', err: '' };
  }

  private pushLine(line: string): void {
    this.log.push(line.length > MAX_LINE_CHARS ? line.slice(0, MAX_LINE_CHARS) : line);
    if (this.log.length > MAX_LOG_LINES) this.log.splice(0, this.log.length - MAX_LOG_LINES);
  }

  private feed(stream: 'out' | 'err', chunk: string): void {
    const parts = (this.carry[stream] + chunk).split('\n');
    const rest = parts.pop() ?? '';
    for (const p of parts) {
      const line = p.endsWith('\r') ? p.slice(0, -1) : p;
      this.pushLine(stream === 'err' ? `! ${line}` : line);
    }
    this.carry[stream] = rest.slice(0, MAX_LINE_CHARS);
    if (parts.length > 0) this.emitSoon();
  }

  private terminate(cur: Current): void {
    const child = cur.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      // Not spawned yet (execute checks stopRequested) or already gone.
      return;
    }
    if (!signal(child, 'SIGTERM')) return;
    // The whole group gets SIGKILL after the grace period, even if the leader left: its children may linger.
    const t = setTimeout(() => { signal(child, 'SIGKILL'); }, this.killGraceMs);
    child.once('close', () => clearTimeout(t));
  }

  private async execute(cur: Current, req: RunRequest): Promise<void> {
    let argv: string[];
    let extraEnv: string[];
    try {
      const settings = await (this.o.loadSettings ?? loadAgentSettings)();
      argv = parseCommand(settings.command);
      extraEnv = settings.env ?? [];
    } catch (e) {
      cur.finish(e instanceof Error ? e.message : String(e), null);
      return;
    }
    if (cur.stopRequested) { cur.finish('stopped', null); return; }

    let run: { dir: string; mcpConfig: string };
    try {
      run = this.makeRunDir();
    } catch (e) {
      cur.finish(`could not write the MCP config in ${this.o.configDir}: ${e instanceof Error ? e.message : String(e)}`, null);
      return;
    }
    const finish = cur.finish;
    cur.finish = (error, code) => { rmSync(run.dir, { recursive: true, force: true }); finish(error, code); };

    const prompt = buildPrompt(req);
    const mcpUrl = `${this.o.url}/mcp`;
    const useStdin = !hasPlaceholder(argv, 'prompt');
    const filled = fillCommand(argv, {
      prompt, mcp_config: run.mcpConfig, mcp_url: mcpUrl, token: this.o.token, repo: this.o.repoDir,
    });
    const [cmd, ...args] = filled as [string, ...string[]];
    const cmdName = argv[0]!;

    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        cwd: run.dir,
        env: agentEnv(extraEnv, { REVIEW_CANVAS_MCP_URL: mcpUrl, REVIEW_CANVAS_TOKEN: this.o.token, REVIEW_CANVAS_REPO: this.o.repoDir }),
        stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        shell: false,
        // Its own process group, so stop and timeout reach the agent's children too.
        detached: GROUPS,
      });
    } catch (e) {
      cur.finish(`could not start ${cmdName}: ${e instanceof Error ? e.message : String(e)}`, null);
      return;
    }
    cur.child = child;

    const timer = setTimeout(() => { cur.timedOut = true; this.terminate(cur); }, this.maxRunMs);
    let exitFallback: NodeJS.Timeout | null = null;
    const end = (error: string | null, code: number | null): void => {
      clearTimeout(timer);
      if (exitFallback) clearTimeout(exitFallback);
      cur.finish(error, code);
    };
    const exitError = (code: number | null, signal: NodeJS.Signals | null): string | null =>
      code === 0 ? null : code === null ? `killed by signal ${signal ?? 'unknown'}` : `exited with code ${code}`;

    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => this.feed('out', d));
    child.stderr!.on('data', (d: string) => this.feed('err', d));
    if (useStdin && child.stdin) {
      child.stdin.on('error', () => { /* child closed stdin early */ });
      child.stdin.end(prompt);
    }
    child.on('error', (err: NodeJS.ErrnoException) => {
      end(err.code === 'ENOENT' ? `command not found: ${cmdName}` : `could not start ${cmdName}: ${err.message}`, null);
    });
    // 'close' waits for the pipes; a grandchild holding them must not hang us.
    child.on('exit', (code, signal) => {
      // The agent is done: anything it left running in its group goes too.
      if (GROUPS && child.pid !== undefined) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* group already gone */ } }
      exitFallback = setTimeout(() => {
        child.stdout?.destroy(); child.stderr?.destroy();
        end(exitError(code, signal), code);
      }, CLOSE_WAIT_MS);
    });
    child.on('close', (code, signal) => end(exitError(code, signal), code));
  }
}

/** Signals the child's whole process group where there are groups, else the child. False when nothing was signalled. */
function signal(child: ChildProcess, sig: NodeJS.Signals): boolean {
  if (GROUPS && child.pid !== undefined) {
    try { process.kill(-child.pid, sig); return true; } catch { /* group gone: try the child itself */ }
  }
  return child.kill(sig);
}
