import { Command } from 'commander';
import { openRepo } from '../git/repo.ts';
import { EXTRACTOR_VERSION } from '../index/extract.ts';
import { indexCommit } from '../index/indexer.ts';
import { openStore } from '../store/store.ts';
import { storePathFor } from '../store/location.ts';
import { defaultGh } from '../stack/github.ts';
import { loadStack } from '../stack/load.ts';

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
    const store = openStore(await storePathFor(repo.dir), { extractorVersion: EXTRACTOR_VERSION });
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
    const store = openStore(await storePathFor(repo.dir), { extractorVersion: EXTRACTOR_VERSION });
    try {
      const report = await loadStack(repo, store, {
        top, base: opts.base, fetch: opts.fetch, gh: defaultGh(repo.dir),
      });
      console.log(JSON.stringify(report, null, 2));
    } finally {
      store.close();
    }
  }));

await program.parseAsync(process.argv);
