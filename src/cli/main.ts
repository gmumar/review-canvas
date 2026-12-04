import { resolve } from 'node:path';
import { Command } from 'commander';
import { openRepo } from '../git/repo.ts';
import { indexCommit } from '../index/indexer.ts';
import { openStore } from '../store/store.ts';
import { storePathFor } from '../store/location.ts';
import { defaultGh } from '../stack/github.ts';
import { loadStack } from '../stack/load.ts';
import { analyzeStack } from '../analysis/analyze.ts';
import type { ReadingOrder } from '../analysis/reading.ts';
import { entryPaths, findEntries } from '../analysis/entries.ts';
import { loadConfig, loadReviewConfig } from '../config/config.ts';
import { baseFor, defaultBase } from '../stack/ancestry.ts';
import { loadGraph } from '../graph/load.ts';
import { diffSymbols } from '../diff/symbols.ts';
import { getSymbols } from '../index/indexer.ts';
import { addClues, traceFlow, type FlowPath } from '../flow/trace.ts';
import { compareFlows, idMapFrom } from '../flow/compare.ts';
import { readLocalFlow } from '../flow/local.ts';
import { openSession } from '../session/session.ts';
import { startServer } from '../server/http.ts';
import { readServerInfo, serverInfoPath, writeServerInfo } from '../server/info.ts';
import { registerApi } from '../server/api.ts';
import { DEFAULT_DIST, registerStatic } from '../server/static.ts';
import { registerQuestionRoute } from '../server/questions-route.ts';
import { registerHiddenRoute } from '../server/hidden-route.ts';
import { registerAgentRoutes } from '../server/agent-route.ts';
import { registerCompareRoute } from '../server/compare-route.ts';
import { AgentRunner } from '../agent/runner.ts';
import { openerFor } from './opener.ts';
import { bridgeStdio } from '../mcp/stdio-bridge.ts';
import { access, rm } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/** The git toplevel of a directory: server.json lives next to the store, which is keyed on it. */
const toplevel = async (dir: string): Promise<string> => (await openRepo(resolve(dir))).dir;
/** The stack's top branch: the one named, else the checked-out branch. */
const topOf = async (top: string | undefined, dir: string): Promise<string> => {
  if (top !== undefined) return top;
  const cur = await (await openRepo(resolve(dir))).currentBranch();
  if (cur === null) throw new Error('not on a branch (detached HEAD): name the top branch of the stack');
  return cur;
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Builds the web bundle on first use (a fresh checkout has no dist/). */
async function ensureWebBuilt(): Promise<void> {
  try {
    await access(join(DEFAULT_DIST, 'index.html'));
  } catch {
    console.log('building web bundle...');
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../../scripts/build-web.mjs', import.meta.url))]);
  }
}

/** Opens a URL in the default browser: a fixed command with an args array, never a shell string. */
function openBrowser(url: string): void {
  const { cmd, args } = openerFor(process.platform, url);
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.error(`review-canvas: could not open a browser; open ${url} yourself`));
  child.unref();
}

const ORDERS = ['steps', 'spec', 'tests-first', 'by-pr'];

/** Wraps a command action: prints a one-line error and sets exit code 1 on failure. */
function guarded<A extends unknown[]>(fn: (...args: A) => Promise<void>) {
  return async (...args: A): Promise<void> => {
    try {
      await fn(...args);
    } catch (e) {
      console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    }
  };
}

const program = new Command().name('review-canvas');
// --no-fetch means no network at all: git must not lazily download missing objects in a partial clone either.
program.hook('preAction', (_cmd, action) => {
  if (action.opts().fetch === false) process.env.GIT_NO_LAZY_FETCH = '1';
});

program
  .command('index')
  .description('Index a commit into the local graph store')
  .option('--rev <rev>', 'revision to index', 'HEAD')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (opts: { rev: string; repo: string }) => {
    const repo = await openRepo(opts.repo);
    const store = openStore(await storePathFor(repo.dir));
    try {
      console.log(JSON.stringify(await indexCommit(repo, store, opts.rev)));
    } finally {
      store.close();
    }
  }));

program
  .command('stack')
  .description('Resolve a PR stack and report symbol changes per layer')
  .argument('[top]', 'top branch of the stack (default: the checked-out branch)')
  .option('--base <branch>', 'base branch (default: main or master)')
  .option('--no-fetch', 'do not run git fetch')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (topArg: string | undefined, opts: { base?: string; fetch: boolean; repo: string }) => {
    const top = await topOf(topArg, opts.repo);
    const repo = await openRepo(opts.repo);
    const store = openStore(await storePathFor(repo.dir));
    try {
      const report = await loadStack(repo, store, {
        top, base: opts.base, fetch: opts.fetch, gh: defaultGh(repo.dir),
      });
      console.log(JSON.stringify(report, null, 2));
    } finally {
      store.close();
    }
  }));

program
  .command('analyze')
  .description('Analyze a PR stack: groups, steps, risks, spec coverage and a reading path')
  .argument('[top]', 'top branch of the stack (default: the checked-out branch)')
  .option('--base <branch>', 'base branch (default: main or master)')
  .option('--no-fetch', 'do not run git fetch')
  .option('--spec <file>', 'spec markdown file to link against')
  .option('--config <file>', 'config file (default: .review-canvas.json in the repo)')
  .option('--order <order>', `reading order: ${ORDERS.join(', ')}`, 'steps')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (topArg: string | undefined, opts: {
    base?: string; fetch: boolean; spec?: string; config?: string; order: string; repo: string;
  }) => {
    const top = await topOf(topArg, opts.repo);
    if (!ORDERS.includes(opts.order)) throw new Error(`unknown order: ${opts.order} (use ${ORDERS.join(', ')})`);
    const repo = await openRepo(opts.repo);
    const { cfg, note } = await loadReviewConfig(repo.dir, {
      file: opts.config, top, base: await baseFor(repo, top, opts.base ?? (await defaultBase(repo))),
    });
    if (note !== null) console.error(`review-canvas: ${note}`);
    const store = openStore(await storePathFor(repo.dir));
    try {
      const result = await analyzeStack(repo, store, {
        top, base: opts.base, fetch: opts.fetch, gh: defaultGh(repo.dir), specPath: opts.spec, cfg,
        order: opts.order as ReadingOrder,
      });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      store.close();
    }
  }));

/** Opens repo and store, indexes `rev`, and runs `fn` with its graph. */
async function withGraph<T>(
  repoDir: string, rev: string,
  fn: (c: { repo: Awaited<ReturnType<typeof openRepo>>; store: ReturnType<typeof openStore>; g: ReturnType<typeof loadGraph> }) => Promise<T>,
): Promise<T> {
  const repo = await openRepo(repoDir);
  const store = openStore(await storePathFor(repo.dir));
  try {
    const { commit } = await indexCommit(repo, store, rev);
    return await fn({ repo, store, g: loadGraph(store, commit) });
  } finally {
    store.close();
  }
}

program
  .command('trace')
  .description('Trace calls forward or backward from a symbol, with grep clues for gaps')
  .argument('<symbolId>', 'symbol id')
  .option('--rev <rev>', 'revision', 'HEAD')
  .option('--backward', 'trace callers instead of callees')
  .option('--depth <n>', 'maximum depth (default: maxTraceDepth from the config)')
  .option('--before <rev>', 'also trace at this revision and print { before, after, diff }')
  .option('--config <file>', 'config file (default: .review-canvas.json in the repo)')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (id: string, opts: { rev: string; backward?: boolean; depth?: string; before?: string; config?: string; repo: string }) => {
    const dir = opts.backward ? 'backward' : 'forward';
    const repo = await openRepo(opts.repo);
    const cfg = await loadConfig(repo.dir, opts.config);
    const depth = opts.depth === undefined ? cfg.maxTraceDepth : Number(opts.depth);
    if (!Number.isInteger(depth) || depth < 0) throw new Error(`invalid depth: ${opts.depth}`);
    const store = openStore(await storePathFor(repo.dir));
    try {
      const graphAt = async (rev: string) => loadGraph(store, (await indexCommit(repo, store, rev)).commit);
      const after = await graphAt(opts.rev);
      if (!after.symbols.has(id)) throw new Error(`unknown symbol: ${id}`);
      const afterFlow = await addClues(repo, after, traceFlow(after, id, dir, depth));
      if (!opts.before) {
        console.log(JSON.stringify(afterFlow, null, 2));
        return;
      }
      const before = await graphAt(opts.before);
      const paths = new Set(store.getChangedPaths(before.commit, after.commit));
      const changes = diffSymbols(getSymbols(store, before.commit, paths), getSymbols(store, after.commit, paths));
      const idMap = idMapFrom(changes);
      // The symbol may have had another id before (moved or renamed), or not exist yet (new in `rev`).
      const beforeId = [...idMap].find(([, now]) => now === id)?.[0] ?? id;
      const beforeFlow: FlowPath = before.symbols.has(beforeId)
        ? await addClues(repo, before, traceFlow(before, beforeId, dir, depth))
        : { start: beforeId, direction: dir, nodes: [], edges: [], gaps: [] };
      const diff = compareFlows(beforeFlow, afterFlow, idMap);
      console.log(JSON.stringify({ before: beforeFlow, after: afterFlow, diff }, null, 2));
    } finally {
      store.close();
    }
  }));

program
  .command('paths')
  .description('Show call paths from entry points to a symbol')
  .argument('<symbolId>', 'symbol id')
  .option('--rev <rev>', 'revision', 'HEAD')
  .option('--max <n>', 'maximum number of paths (default: maxEntryPaths from the config)')
  .option('--config <file>', 'config file (default: .review-canvas.json in the repo)')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (id: string, opts: { rev: string; max?: string; config?: string; repo: string }) => {
    const cfg = await loadConfig(resolve(opts.repo), opts.config);
    const max = opts.max === undefined ? cfg.maxEntryPaths : Number(opts.max);
    if (!Number.isInteger(max) || max < 1) throw new Error(`invalid max: ${opts.max}`);
    await withGraph(opts.repo, opts.rev, async ({ store, g }) => {
      if (!g.symbols.has(id)) throw new Error(`unknown symbol: ${id}`);
      console.log(JSON.stringify(entryPaths(g, id, findEntries(store, g, cfg), max), null, 2));
    });
  }));

program
  .command('local')
  .description('Show data flow inside one function')
  .argument('<symbolId>', 'symbol id')
  .option('--rev <rev>', 'revision', 'HEAD')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (id: string, opts: { rev: string; repo: string }) => {
    await withGraph(opts.repo, opts.rev, async ({ repo, g }) => {
      console.log(JSON.stringify(await readLocalFlow(repo, g, id), null, 2));
    });
  }));

program
  .command('serve')
  .description('Serve the review session over localhost HTTP (MCP at /mcp, bearer token required)')
  .argument('[top]', 'top branch of the stack (default: the checked-out branch)')
  .option('--base <branch>', 'base branch (default: main or master)')
  .option('--spec <file>', 'spec markdown file to link against')
  .option('--config <file>', 'config file (default: .review-canvas.json in the repo)')
  .option('--no-fetch', 'do not run git fetch')
  .option('--no-open', 'do not open the page in the browser (also: REVIEW_CANVAS_NO_OPEN=1)')
  .option('--port <n>', 'port to listen on (default: random)')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (topArg: string | undefined, opts: {
    base?: string; spec?: string; config?: string; fetch: boolean; open: boolean; port?: string; repo: string;
  }) => {
    const top = await topOf(topArg, opts.repo);
    const port = opts.port === undefined ? undefined : Number(opts.port);
    if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) throw new Error(`invalid port: ${opts.port}`);
    const repoDir = await toplevel(opts.repo);
    const stop = new Promise<void>(done => {
      process.once('SIGINT', done);
      process.once('SIGTERM', done);
    });
    const session = await openSession({
      repoDir, top, base: opts.base, specPath: opts.spec, configFile: opts.config, fetch: opts.fetch, gh: defaultGh(repoDir),
    });
    let server;
    try {
      registerQuestionRoute();
      registerHiddenRoute();
      registerAgentRoutes();
      registerCompareRoute();
      registerApi();
      await ensureWebBuilt();
      registerStatic();
      const configDir = dirname(await serverInfoPath(repoDir));
      server = await startServer(session, {
        port,
        makeAgent: ({ url, token, session: s }) => new AgentRunner({ session: s, repoDir, url, token, configDir, autoAnswer: true }),
        compare: {
          repoDir, fetch: opts.fetch, gh: defaultGh(repoDir),
          initial: { base: session.analysis.report.base.branch.replace(/^origin\//, ''), head: { kind: 'branch', name: top } },
          open: a => openSession({
            repoDir, top: a.top, base: a.base, topLabel: a.label, specPath: opts.spec, configFile: opts.config, fetch: opts.fetch, gh: defaultGh(repoDir),
          }),
        },
      });
      await writeServerInfo(repoDir, { url: server.url, token: server.token, pid: process.pid });
      // The token rides in the link: the page itself carries none, so loading it without the link grants nothing.
      const link = `${server.url}/?token=${server.token}`;
      console.log(`review-canvas serving ${server.url}`);
      console.log(`MCP: ${server.url}/mcp  token: ${server.token}`);
      console.log(`review-canvas: open ${link}`);
      if (opts.open && process.env.REVIEW_CANVAS_NO_OPEN !== '1') openBrowser(link);
      await stop;
    } finally {
      try {
        await server?.close();
      } finally {
        try {
          (server?.session ?? session).close();
        } finally {
          // Only remove server.json if it is still ours: another server may have replaced it.
          if ((await readServerInfo(repoDir))?.pid === process.pid) await rm(await serverInfoPath(repoDir), { force: true });
        }
      }
    }
  }));

const NO_SERVER = 'no review-canvas server running in this repo; run review-canvas serve first';

/** server.json must point at this machine: never send the token anywhere else. */
function loopbackOnly(url: string): void {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error(`bad server url in server.json: ${url}`); }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
    throw new Error(`server.json points at ${u.origin}, not this machine; refusing to send the token there`);
  }
}

program
  .command('mcp')
  .description('Bridge stdio to the running review-canvas server (for an MCP client config)')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (opts: { repo: string }) => {
    const info = await readServerInfo(await toplevel(opts.repo));
    if (!info) throw new Error(NO_SERVER);
    if (!alive(info.pid)) throw new Error('review-canvas server in this repo is not running (stale server.json); run review-canvas serve');
    loopbackOnly(info.url);
    await bridgeStdio(info);
  }));

program
  .command('ask')
  .description('Ask a question about a symbol or file; the agent answers it through MCP')
  .argument('<target>', 'symbol id or file path')
  .argument('<question...>', 'the question')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (target: string, question: string[], opts: { repo: string }) => {
    const info = await readServerInfo(await toplevel(opts.repo));
    if (!info) throw new Error(NO_SERVER);
    loopbackOnly(info.url);
    let res: Response;
    try {
      res = await fetch(`${info.url}/api/questions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${info.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ target, text: question.join(' ') }),
      });
    } catch {
      throw new Error(NO_SERVER);
    }
    const json = await res.json() as { id?: number; error?: string };
    if (!res.ok) throw new Error(json.error ?? `server returned ${res.status}`);
    console.log(`question:${json.id}`);
  }));

await program.parseAsync(process.argv);
