import { execFile, spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX_BUFFER = 256 * 1024 * 1024;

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
  refExists(ref: string): Promise<boolean>;
  fetch(remote: string, branches: string[]): Promise<boolean>;
  /** Fixed-string search of text files in a commit; at most `max` hits. */
  grep(commit: string, literal: string, max: number): Promise<{ path: string; line: number }[]>;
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

  return {
    dir,
    async revParse(rev) {
      return (await git('rev-parse', '--verify', `${rev}^{commit}`)).trim();
    },
    async mergeBase(a, b) {
      return (await git('merge-base', a, b)).trim();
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
      try {
        await git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
        return true;
      } catch {
        return false;
      }
    },
    async remoteHeads(remote, names) {
      if (names.length === 0) return new Set();
      try {
        const out = await git('ls-remote', '--heads', remote, ...names);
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
      let out: string;
      try {
        out = await git('grep', '-n', '-F', '-I', '--null', '-e', literal, commit, '--');
      } catch (e) {
        if ((e as { code?: number }).code === 1) return []; // no match
        throw e;
      }
      const hits: { path: string; line: number }[] = [];
      for (const rec of out.split('\n')) {
        if (rec === '') continue;
        // "<commit>:<path>\0<line>\0<text>"
        const first = rec.indexOf('\0');
        const second = rec.indexOf('\0', first + 1);
        if (first === -1 || second === -1) continue;
        const prefix = `${commit}:`;
        const raw = rec.slice(0, first);
        hits.push({ path: raw.startsWith(prefix) ? raw.slice(prefix.length) : raw, line: Number(rec.slice(first + 1, second)) });
        if (hits.length >= max) break;
      }
      return hits;
    },
    async fetch(remote, branches) {
      try {
        await run('git', ['-C', dir, 'fetch', '--quiet', remote, ...branches], {
          maxBuffer: MAX_BUFFER,
          timeout: 60_000,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}
