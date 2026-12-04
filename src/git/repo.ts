import { execFile, spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;

/** Environment for commands that may touch the network: never prompt, never wait on ssh. */
function networkEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes -o ConnectTimeout=10',
  };
}

export type TreeEntry = { path: string; blobSha: string; size: number };
export type RefInfo = { name: string; sha: string; remote: boolean };

export interface Repo {
  dir: string;
  revParse(rev: string): Promise<string>;
  mergeBase(a: string, b: string): Promise<string>;
  listTree(commit: string): Promise<TreeEntry[]>;
  readBlobs(shas: string[]): AsyncIterable<{ sha: string; content: Buffer }>;
  firstParentRange(from: string, to: string): Promise<string[]>;
  listRefs(): Promise<RefInfo[]>;
  /** The checked-out branch, or null on a detached HEAD. */
  currentBranch(): Promise<string | null>;
  refExists(ref: string): Promise<boolean>;
  fetch(remote: string, branches: string[]): Promise<boolean>;
  /** Fixed-string search of text files in a commit; at most `max` hits. */
  grep(commit: string, literal: string, max: number): Promise<{ path: string; line: number }[]>;
  /** One `git grep` for several literals; hits are attributed back to each literal (at most `max` per literal). */
  grepMany(commit: string, literals: string[], max: number): Promise<Map<string, { path: string; line: number }[]>>;
  /** Added or changed line numbers (new side) per path, from `git diff -U0 base head`. */
  changedLines(base: string, head: string, paths: string[]): Promise<Map<string, number[]>>;
  /** Removed or changed line numbers (old side) per old path, from the same diff. A deleted file counts all its lines. */
  removedLines(base: string, head: string, paths: string[]): Promise<Map<string, number[]>>;
  /** Branch names (from `names`) that exist on the remote; null if the remote is unreachable. */
  remoteHeads(remote: string, names: string[]): Promise<Set<string> | null>;
  /** Full commit messages, in the order of `shas`. */
  commitMessages(shas: string[]): Promise<string[]>;
}

export async function openRepo(startDir: string): Promise<Repo> {
  let dir: string;
  try {
    const { stdout } = await run('git', ['-C', startDir, 'rev-parse', '--show-toplevel']);
    dir = await realpath(stdout.trim());
  } catch {
    throw new Error(`not a git repository: ${startDir}`);
  }
  const git = async (...args: string[]): Promise<string> => {
    const { stdout } = await run('git', ['-C', dir, ...args], { maxBuffer: MAX_BUFFER });
    return stdout;
  };

  const lines = (out: string): string[] => out.split('\n').filter(l => l !== '');

  const grepLiterals = async (commit: string, literals: string[], max: number): Promise<Map<string, { path: string; line: number }[]>> => {
    const result = new Map<string, { path: string; line: number }[]>();
    const unique = [...new Set(literals)];
    for (const l of unique) result.set(l, []);
    if (unique.length === 0) return result;
    let out: string;
    try {
      out = await git('grep', '-n', '-F', '-I', '--null', ...unique.flatMap(l => ['-e', l]), commit, '--');
    } catch (e) {
      if ((e as { code?: number }).code === 1) return result; // no match
      throw e;
    }
    const prefix = `${commit}:`;
    for (const rec of out.split('\n')) {
      if (rec === '') continue;
      // "<commit>:<path>\0<line>\0<text>"
      const first = rec.indexOf('\0');
      const second = rec.indexOf('\0', first + 1);
      if (first === -1 || second === -1) continue;
      const raw = rec.slice(0, first);
      const hit = { path: raw.startsWith(prefix) ? raw.slice(prefix.length) : raw, line: Number(rec.slice(first + 1, second)) };
      const text = rec.slice(second + 1);
      for (const l of unique) {
        const list = result.get(l)!;
        if (list.length < max && text.includes(l)) list.push(hit);
      }
    }
    return result;
  };

  return {
    dir,
    async revParse(rev) {
      if (rev.startsWith('-')) throw new Error(`bad revision: ${rev}`);
      return (await git('rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`)).trim();
    },
    async mergeBase(a, b) {
      return (await git('merge-base', '--end-of-options', a, b)).trim();
    },
    async listTree(commit) {
      const out = await git('ls-tree', '-r', '-l', '-z', commit);
      const entries: TreeEntry[] = [];
      for (const rec of out.split('\0')) {
        if (rec === '') continue;
        // "<mode> <type> <sha> <size>\t<path>"
        const tab = rec.indexOf('\t');
        const [, type, sha, size] = rec.slice(0, tab).split(/\s+/);
        if (type !== 'blob') continue;
        entries.push({ path: rec.slice(tab + 1), blobSha: sha, size: Number(size) });
      }
      return entries;
    },
    async *readBlobs(shas) {
      if (shas.length === 0) return;
      const child = spawn('git', ['-C', dir, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', d => { stderr += d; });
      child.stdin.on('error', () => {});
      child.stdin.end(shas.join('\n') + '\n');

      let buf: Buffer = Buffer.alloc(0);
      const iter = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
      let ended = false;
      const fill = async (): Promise<boolean> => {
        if (ended) return false;
        const r = await iter.next();
        if (r.done) { ended = true; return false; }
        buf = buf.length === 0 ? r.value : Buffer.concat([buf, r.value]);
        return true;
      };
      try {
        for (let i = 0; i < shas.length; i++) {
          let nl: number;
          while ((nl = buf.indexOf(0x0a)) === -1) {
            if (!(await fill())) throw new Error(`git cat-file ended early: ${stderr.trim()}`);
          }
          const header = buf.subarray(0, nl).toString();
          const parts = header.split(' ');
          if (parts[1] === 'missing') throw new Error(`missing object: ${parts[0]}`);
          const size = Number(parts[2]);
          const need = nl + 1 + size + 1;
          while (buf.length < need) {
            if (!(await fill())) throw new Error(`git cat-file ended early: ${stderr.trim()}`);
          }
          const content = Buffer.from(buf.subarray(nl + 1, nl + 1 + size));
          buf = buf.subarray(need);
          yield { sha: parts[0], content };
        }
      } finally {
        child.kill();
      }
    },
    async firstParentRange(from, to) {
      return lines(await git('rev-list', '--first-parent', '--reverse', `${from}..${to}`));
    },
    async currentBranch() {
      try { return (await git('symbolic-ref', '--short', '-q', 'HEAD')).trim() || null; } catch { return null; }
    },
    async listRefs() {
      const out = await git('for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads', 'refs/remotes');
      const refs: RefInfo[] = [];
      for (const line of lines(out)) {
        const [full, sha] = line.split('\0');
        const remote = full.startsWith('refs/remotes/');
        const name = full.replace(/^refs\/(heads|remotes)\//, '');
        if (remote && name.endsWith('/HEAD')) continue;
        refs.push({ name, sha, remote });
      }
      return refs;
    },
    async refExists(ref) {
      if (ref.startsWith('-')) return false;
      try {
        await git('rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`);
        return true;
      } catch {
        return false;
      }
    },
    async remoteHeads(remote, names) {
      if (names.length === 0) return new Set();
      if (remote.startsWith('-')) return null;
      try {
        const { stdout: out } = await run('git', ['-C', dir, 'ls-remote', '--heads', remote, '--', ...names], {
          maxBuffer: MAX_BUFFER,
          timeout: 15_000,
          env: networkEnv(),
        });
        const wanted = new Set(names);
        const found = new Set<string>();
        for (const line of lines(out)) {
          const ref = line.split('\t')[1] ?? '';
          const name = ref.replace(/^refs\/heads\//, '');
          if (wanted.has(name)) found.add(name);
        }
        return found;
      } catch {
        return null;
      }
    },
    async commitMessages(shas) {
      if (shas.length === 0) return [];
      const out = await git('log', '--no-walk=unsorted', '--format=%B%x00', ...shas, '--');
      return out.split('\0').slice(0, shas.length).map(m => m.trim());
    },
    async grep(commit, literal, max) {
      return (await grepLiterals(commit, [literal], max)).get(literal) ?? [];
    },
    async grepMany(commit, literals, max) {
      return grepLiterals(commit, literals, max);
    },
    async changedLines(base, head, paths) {
      return diffLineNos(paths.length === 0 ? '' : await git('diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', base, head, '--', ...paths), 'new');
    },
    async removedLines(base, head, paths) {
      return diffLineNos(paths.length === 0 ? '' : await git('diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', base, head, '--', ...paths), 'old');
    },
    async fetch(remote, branches) {
      // Branch names come from PR data: one starting with '-' must never be read as an option.
      const safe = branches.filter(b => !b.startsWith('-'));
      if (remote.startsWith('-') || safe.length === 0) return false;
      try {
        await run('git', ['-C', dir, 'fetch', '--quiet', '--end-of-options', remote, ...safe], {
          maxBuffer: MAX_BUFFER,
          timeout: 60_000,
          env: networkEnv(),
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Line numbers per path from a `git diff -U0`: the new side's added or changed lines keyed by new path (`new`), or the
 * old side's removed or changed lines keyed by old path (`old`). A path with no lines on that side is left out.
 */
export function diffLineNos(out: string, side: 'new' | 'old'): Map<string, number[]> {
  const result = new Map<string, number[]>();
  const [mark, prefix, hunk] = side === 'new' ? ['+++ ', 'b/', /\+(\d+)(?:,(\d+))?/] as const : ['--- ', 'a/', /-(\d+)(?:,(\d+))?/] as const;
  let current: number[] | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith(mark)) {
      const p = line.slice(4);
      if (p === '/dev/null') { current = null; continue; }
      const name = p.startsWith(prefix) ? p.slice(2) : p;
      current = result.get(name) ?? [];
      result.set(name, current);
    } else if (current && line.startsWith('@@')) {
      const m = hunk.exec(line);
      if (!m) continue;
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      for (let i = 0; i < count; i++) current.push(start + i);
    }
  }
  for (const [k, v] of result) if (v.length === 0) result.delete(k);
  return result;
}
