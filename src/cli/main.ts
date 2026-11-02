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
import { loadConfig } from '../config/config.ts';
import { loadGraph } from '../graph/load.ts';
import { diffSymbols } from '../diff/symbols.ts';
import { getSymbols } from '../index/indexer.ts';
import { addClues, traceFlow } from '../flow/trace.ts';
import { compareFlows, idMapFrom } from '../flow/compare.ts';
import { readLocalFlow } from '../flow/local.ts';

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
  .argument('<top>', 'top branch of the stack')
  .option('--base <branch>', 'base branch (default: main or master)')
  .option('--no-fetch', 'do not run git fetch')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (top: string, opts: { base?: string; fetch: boolean; repo: string }) => {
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
  .argument('<top>', 'top branch of the stack')
  .option('--base <branch>', 'base branch (default: main or master)')
  .option('--no-fetch', 'do not run git fetch')
  .option('--spec <file>', 'spec markdown file to link against')
  .option('--config <file>', 'config file (default: .review-canvas.json in the repo)')
  .option('--order <order>', `reading order: ${ORDERS.join(', ')}`, 'steps')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (top: string, opts: {
    base?: string; fetch: boolean; spec?: string; config?: string; order: string; repo: string;
  }) => {
    if (!ORDERS.includes(opts.order)) throw new Error(`unknown order: ${opts.order} (use ${ORDERS.join(', ')})`);
    const repo = await openRepo(opts.repo);
    const cfg = await loadConfig(repo.dir, opts.config);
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
  .option('--depth <n>', 'maximum depth', '8')
  .option('--before <rev>', 'also trace at this revision and print { before, after, diff }')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (id: string, opts: { rev: string; backward?: boolean; depth: string; before?: string; repo: string }) => {
    const dir = opts.backward ? 'backward' : 'forward';
    const depth = Number(opts.depth);
    if (!Number.isInteger(depth) || depth < 0) throw new Error(`invalid depth: ${opts.depth}`);
    const repo = await openRepo(opts.repo);
    const store = openStore(await storePathFor(repo.dir));
    try {
      const trace = async (rev: string) => {
        const g = loadGraph(store, (await indexCommit(repo, store, rev)).commit);
        if (!g.symbols.has(id)) throw new Error(`unknown symbol: ${id}`);
        return { g, flow: await addClues(repo, g, traceFlow(g, id, dir, depth)) };
      };
      const after = await trace(opts.rev);
      if (!opts.before) {
        console.log(JSON.stringify(after.flow, null, 2));
        return;
      }
      const before = await trace(opts.before);
      const paths = new Set(store.getChangedPaths(before.g.commit, after.g.commit));
      const changes = diffSymbols(getSymbols(store, before.g.commit, paths), getSymbols(store, after.g.commit, paths));
      const diff = compareFlows(before.flow, after.flow, idMapFrom(changes));
      console.log(JSON.stringify({ before: before.flow, after: after.flow, diff }, null, 2));
    } finally {
      store.close();
    }
  }));

program
  .command('paths')
  .description('Show call paths from entry points to a symbol')
  .argument('<symbolId>', 'symbol id')
  .option('--rev <rev>', 'revision', 'HEAD')
  .option('--max <n>', 'maximum number of paths', '5')
  .option('--config <file>', 'config file')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(guarded(async (id: string, opts: { rev: string; max: string; config?: string; repo: string }) => {
    const max = Number(opts.max);
    if (!Number.isInteger(max) || max < 1) throw new Error(`invalid max: ${opts.max}`);
    const cfg = await loadConfig(resolve(opts.repo), opts.config);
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

await program.parseAsync(process.argv);
