import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { INDEX_VERSION } from '../index/version.ts';
import type {
  CommitFile, Edge, EdgeKind, FileFacts, LanguageId, PrMeta, UnresolvedRef,
} from '../graph/types.ts';

export interface Store {
  /** Underlying database, so other modules can add their own tables. */
  readonly db: DatabaseSync;
  hasBlob(sha: string, lang: LanguageId | null): boolean;
  putBlob(sha: string, lang: LanguageId | null, facts: FileFacts | null, status: CommitFile['status']): void;
  getBlobFacts(sha: string, lang: LanguageId | null): FileFacts | null;
  hasCommit(sha: string): boolean;
  putCommit(sha: string, files: CommitFile[], symbolCount: number): void;
  getCommitSummary(sha: string): CommitSummary | null;
  /** Sorted paths whose blob differs between two indexed commits, or that exist in only one of them. */
  getChangedPaths(a: string, b: string): string[];
  getCommitFiles(sha: string): CommitFile[];
  replaceGraph(commit: string, edges: Edge[], unresolved: UnresolvedRef[]): void;
  getEdges(commit: string, filter?: { kind?: EdgeKind; src?: string; dst?: string }): Edge[];
  getUnresolved(commit: string): UnresolvedRef[];
  putPrCache(prs: PrMeta[]): void;
  getPrCache(): PrMeta[];
  getPrCacheTime(): string | null;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface CommitSummary {
  files: number; parsed: number; skipped: number; unsupported: number; failed: number; symbols: number; edges: number;
}

const META_SCHEMA = 'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS blobs (sha TEXT NOT NULL, lang TEXT NOT NULL, status TEXT NOT NULL, facts_json TEXT, PRIMARY KEY (sha, lang));
CREATE TABLE IF NOT EXISTS commits (sha TEXT PRIMARY KEY, indexed_at INTEGER NOT NULL, symbols INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS commit_files (
  commit_sha TEXT NOT NULL, path TEXT NOT NULL, blob_sha TEXT NOT NULL, lang TEXT, status TEXT NOT NULL,
  PRIMARY KEY (commit_sha, path)
);
CREATE TABLE IF NOT EXISTS edges (
  commit_sha TEXT NOT NULL, src TEXT NOT NULL, dst TEXT NOT NULL, kind TEXT NOT NULL, trust TEXT NOT NULL, source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS edges_src ON edges (commit_sha, src);
CREATE INDEX IF NOT EXISTS edges_dst ON edges (commit_sha, dst);
CREATE TABLE IF NOT EXISTS unresolved (
  commit_sha TEXT NOT NULL, src TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL,
  member INTEGER NOT NULL, receiver TEXT
);
CREATE INDEX IF NOT EXISTS unresolved_commit ON unresolved (commit_sha);
CREATE TABLE IF NOT EXISTS pr_cache (head_ref TEXT PRIMARY KEY, json TEXT NOT NULL, fetched_at INTEGER NOT NULL);
`;

export function openStore(dbPath: string, opts?: { indexVersion?: number }): Store {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(META_SCHEMA);
  {
    const want = String(opts?.indexVersion ?? INDEX_VERSION);
    const row = db.prepare("SELECT value FROM meta WHERE key IN ('index_version', 'extractor_version') ORDER BY key = 'index_version' DESC").get() as
      { value: string } | undefined;
    if (row?.value !== want) {
      // Cached data was produced by a different index version: drop everything derived from it and rebuild the schema (PR cache is kept).
      db.exec('BEGIN');
      try {
        for (const t of ['blobs', 'commits', 'commit_files', 'edges', 'unresolved']) db.exec(`DROP TABLE IF EXISTS ${t}`);
        db.exec(SCHEMA);
        db.exec("DELETE FROM meta WHERE key = 'extractor_version'");
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('index_version', ?)").run(want);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } else {
      db.exec(SCHEMA);
    }
  }

  let depth = 0;
  const transaction = <T>(fn: () => T): T => {
    if (depth > 0) return fn();
    db.exec('BEGIN');
    depth++;
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      depth--;
    }
  };
  const tx = (fn: () => void): void => transaction(fn);

  return {
    db,
    hasBlob: (sha, lang) => db.prepare('SELECT 1 FROM blobs WHERE sha = ? AND lang = ?').get(sha, lang ?? '') !== undefined,
    putBlob(sha, lang, facts, status) {
      tx(() => {
        db.prepare('INSERT OR REPLACE INTO blobs (sha, lang, status, facts_json) VALUES (?, ?, ?, ?)')
          .run(sha, lang ?? '', status, facts ? JSON.stringify(facts) : null);
      });
    },
    getBlobFacts(sha, lang) {
      const row = db.prepare('SELECT facts_json FROM blobs WHERE sha = ? AND lang = ?').get(sha, lang ?? '') as { facts_json: string | null } | undefined;
      return row?.facts_json ? (JSON.parse(row.facts_json) as FileFacts) : null;
    },
    hasCommit: (sha) => db.prepare('SELECT 1 FROM commits WHERE sha = ?').get(sha) !== undefined,
    putCommit(sha, files, symbolCount) {
      tx(() => {
        db.prepare('DELETE FROM commit_files WHERE commit_sha = ?').run(sha);
        const ins = db.prepare('INSERT INTO commit_files (commit_sha, path, blob_sha, lang, status) VALUES (?, ?, ?, ?, ?)');
        for (const f of files) ins.run(sha, f.path, f.blobSha, f.lang, f.status);
        db.prepare('INSERT OR REPLACE INTO commits (sha, indexed_at, symbols) VALUES (?, ?, ?)').run(sha, Date.now(), symbolCount);
      });
    },
    getCommitSummary(sha) {
      const c = db.prepare('SELECT symbols FROM commits WHERE sha = ?').get(sha) as { symbols: number } | undefined;
      if (!c) return null;
      const rows = db.prepare('SELECT status, COUNT(*) AS n FROM commit_files WHERE commit_sha = ? GROUP BY status').all(sha) as
        { status: CommitFile['status']; n: number }[];
      const by = (st: CommitFile['status']): number => rows.find((r) => r.status === st)?.n ?? 0;
      const e = db.prepare('SELECT COUNT(*) AS n FROM edges WHERE commit_sha = ?').get(sha) as { n: number };
      return {
        files: rows.reduce((n, r) => n + r.n, 0), parsed: by('parsed'), skipped: by('skipped'),
        unsupported: by('unsupported'), failed: by('failed'), symbols: c.symbols, edges: e.n,
      };
    },
    getChangedPaths(a, b) {
      const rows = db.prepare(`
        SELECT x.path AS path FROM commit_files x LEFT JOIN commit_files y ON y.commit_sha = ? AND y.path = x.path
          WHERE x.commit_sha = ? AND (y.path IS NULL OR y.blob_sha != x.blob_sha)
        UNION
        SELECT y.path AS path FROM commit_files y LEFT JOIN commit_files x ON x.commit_sha = ? AND x.path = y.path
          WHERE y.commit_sha = ? AND x.path IS NULL
        ORDER BY path`).all(b, a, a, b) as { path: string }[];
      return rows.map((r) => r.path);
    },
    getCommitFiles(sha) {
      const rows = db.prepare('SELECT path, blob_sha, lang, status FROM commit_files WHERE commit_sha = ? ORDER BY path').all(sha) as
        { path: string; blob_sha: string; lang: LanguageId | null; status: CommitFile['status'] }[];
      return rows.map((r) => ({ path: r.path, blobSha: r.blob_sha, lang: r.lang, status: r.status }));
    },
    replaceGraph(commit, edges, unresolved) {
      tx(() => {
        db.prepare('DELETE FROM edges WHERE commit_sha = ?').run(commit);
        db.prepare('DELETE FROM unresolved WHERE commit_sha = ?').run(commit);
        const insE = db.prepare('INSERT INTO edges (commit_sha, src, dst, kind, trust, source) VALUES (?, ?, ?, ?, ?, ?)');
        for (const e of edges) insE.run(commit, e.src, e.dst, e.kind, e.trust, e.source);
        const insU = db.prepare('INSERT INTO unresolved (commit_sha, src, name, kind, path, line, member, receiver) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        for (const u of unresolved) insU.run(commit, u.src, u.name, u.kind, u.path, u.line, u.member ? 1 : 0, u.receiver);
      });
    },
    getEdges(commit, filter) {
      const where = ['commit_sha = ?'];
      const params: string[] = [commit];
      if (filter?.kind !== undefined) { where.push('kind = ?'); params.push(filter.kind); }
      if (filter?.src !== undefined) { where.push('src = ?'); params.push(filter.src); }
      if (filter?.dst !== undefined) { where.push('dst = ?'); params.push(filter.dst); }
      return db.prepare(`SELECT src, dst, kind, trust, source FROM edges WHERE ${where.join(' AND ')} ORDER BY rowid`)
        .all(...params) as unknown as Edge[];
    },
    getUnresolved(commit) {
      const rows = db.prepare('SELECT src, name, kind, path, line, member, receiver FROM unresolved WHERE commit_sha = ? ORDER BY rowid')
        .all(commit) as unknown as (Omit<UnresolvedRef, 'member'> & { member: number })[];
      return rows.map((r) => ({ ...r, member: r.member === 1 }));
    },
    putPrCache(prs) {
      tx(() => {
        db.exec('DELETE FROM pr_cache');
        const ins = db.prepare('INSERT OR REPLACE INTO pr_cache (head_ref, json, fetched_at) VALUES (?, ?, ?)');
        const now = Date.now();
        for (const pr of prs) ins.run(pr.headRefName, JSON.stringify(pr), now);
      });
    },
    getPrCache() {
      const rows = db.prepare('SELECT json FROM pr_cache ORDER BY head_ref').all() as { json: string }[];
      return rows.map((r) => JSON.parse(r.json) as PrMeta);
    },
    getPrCacheTime() {
      const row = db.prepare('SELECT MAX(fetched_at) AS t FROM pr_cache').get() as { t: number | null };
      return row.t === null ? null : new Date(row.t).toISOString();
    },
    transaction,
    close: () => db.close(),
  };
}
