import { Command } from 'commander';
import { openRepo } from '../git/repo.ts';
import { EXTRACTOR_VERSION } from '../index/extract.ts';
import { indexCommit } from '../index/indexer.ts';
import { openStore } from '../store/store.ts';
import { storePathFor } from '../store/location.ts';

const program = new Command().name('review-canvas');

program
  .command('index')
  .description('Index a commit into the local graph store')
  .option('--rev <rev>', 'revision to index', 'HEAD')
  .option('--repo <dir>', 'repository directory', process.cwd())
  .action(async (opts: { rev: string; repo: string }) => {
    const repo = await openRepo(opts.repo);
    const store = openStore(await storePathFor(repo.dir), { extractorVersion: EXTRACTOR_VERSION });
    try {
      console.log(JSON.stringify(await indexCommit(repo, store, opts.rev)));
    } finally {
      store.close();
    }
  });

await program.parseAsync(process.argv);
