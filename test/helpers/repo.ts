import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface FixtureRepo {
  dir: string;
  write(file: string, content: string): Promise<void>;
  commit(msg: string): Promise<string>;
  branch(name: string, from?: string): Promise<void>;
  checkout(name: string): Promise<void>;
  git(...args: string[]): Promise<string>;
  cleanup(): Promise<void>;
}

export async function makeRepo(): Promise<FixtureRepo> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-fixture-'));
  const git = async (...args: string[]): Promise<string> => {
    const { stdout } = await run('git', ['-C', dir, ...args], { maxBuffer: 256 * 1024 * 1024 });
    return stdout;
  };
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Test');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'commit.gpgsign', 'false');
  return {
    dir,
    git,
    async write(file, content) {
      const full = path.join(dir, file);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, content);
    },
    async commit(msg) {
      await git('add', '-A');
      await git('commit', '-q', '-m', msg);
      return (await git('rev-parse', 'HEAD')).trim();
    },
    async branch(name, from) {
      await git('branch', name, ...(from ? [from] : []));
    },
    async checkout(name) {
      await git('checkout', '-q', name);
    },
    async cleanup() {
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}
