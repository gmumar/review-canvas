import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;

/** Runs git without a shell. */
const git = async (dir: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> =>
  (await run('git', ['-C', dir, ...args], { maxBuffer: MAX_BUFFER, env: env ? { ...process.env, ...env } : process.env })).stdout;

export interface BranchInfo { name: string; current: boolean; date: string }

/** Local branches plus origin-only ones (by short name). Current first, then newest commit first. */
export async function listBranches(dir: string, current: string | null): Promise<BranchInfo[]> {
  const out = await git(dir, ['for-each-ref', '--format=%(refname)%00%(committerdate:iso-strict)', 'refs/heads', 'refs/remotes/origin']);
  const byName = new Map<string, BranchInfo & { remote: boolean }>();
  for (const line of out.split('\n')) {
    if (line === '') continue;
    const [full, date = ''] = line.split('\0');
    const remote = full!.startsWith('refs/remotes/origin/');
    const name = full!.replace(/^refs\/(heads|remotes\/origin)\//, '');
    if (name === 'HEAD') continue;
    const seen = byName.get(name);
    if (seen && !seen.remote) continue; // the local copy wins
    byName.set(name, { name, current: !remote && name === current, date, remote });
  }
  const time = (b: BranchInfo): number => Date.parse(b.date) || 0;
  return [...byName.values()]
    .map(({ name, current: c, date }) => ({ name, current: c, date }))
    .sort((a, b) => Number(b.current) - Number(a.current) || time(b) - time(a) || a.name.localeCompare(b.name));
}

/** Uncommitted changes, untracked files included (ignored files are not). */
export async function isDirty(dir: string): Promise<boolean> {
  return (await git(dir, ['status', '--porcelain', '--untracked-files=all'])).trim() !== '';
}

let snapshotObjects: string | null = null;

/**
 * A private object folder for snapshots, made once per process. Every git command this process runs afterwards sees
 * it (through GIT_ALTERNATE_OBJECT_DIRECTORIES), but the repo does not: copies of untracked files never land in
 * .git/objects, and the folder is removed when the process exits.
 */
async function snapshotObjectDir(): Promise<string> {
  if (snapshotObjects !== null) return snapshotObjects;
  const root = await mkdtemp(join(tmpdir(), 'rc-objects-'));
  const objects = join(root, 'objects');
  await mkdir(objects, { mode: 0o700 });
  const prev = process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = prev ? `${prev}${delimiter}${objects}` : objects;
  process.once('exit', () => rmSync(root, { recursive: true, force: true }));
  snapshotObjects = objects;
  return objects;
}

/**
 * Snapshots the work tree as a commit on top of HEAD without touching the real index, refs, files or object store: a
 * temporary index file is filled from HEAD, `add -A` brings in the edits and new files, and the tree is committed with
 * no ref. New objects go to a private temp folder (see snapshotObjectDir), never into .git/objects.
 */
export async function snapshotWorktree(dir: string): Promise<string> {
  const objects = await snapshotObjectDir();
  const repoObjects = (await git(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).trim();
  const tmp = await mkdtemp(join(tmpdir(), 'rc-index-'));
  const env = {
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: [repoObjects, ...(process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES ?? '').split(delimiter)]
      .filter(d => d !== '' && d !== objects).join(delimiter),
    GIT_INDEX_FILE: join(tmp, 'index'),
    GIT_AUTHOR_NAME: 'review-canvas', GIT_AUTHOR_EMAIL: 'review-canvas@localhost',
    GIT_COMMITTER_NAME: 'review-canvas', GIT_COMMITTER_EMAIL: 'review-canvas@localhost',
  };
  try {
    await git(dir, ['read-tree', 'HEAD'], env);
    await git(dir, ['add', '-A'], env);
    const tree = (await git(dir, ['write-tree'], env)).trim();
    return (await git(dir, ['commit-tree', tree, '-p', 'HEAD', '-m', 'review-canvas: current changes'], env)).trim();
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Fetches a PR's head from origin into FETCH_HEAD (no branch is made) and returns its sha. */
export async function fetchPrHead(dir: string, number: number): Promise<string> {
  if (!Number.isInteger(number) || number < 1) throw new Error(`bad PR number: ${number}`);
  await run('git', ['-C', dir, 'fetch', '--quiet', 'origin', `pull/${number}/head`], {
    maxBuffer: MAX_BUFFER, timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes -o ConnectTimeout=10' },
  });
  return (await git(dir, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).trim();
}
