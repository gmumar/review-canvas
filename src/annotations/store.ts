import type { DatabaseSync } from 'node:sqlite';

export type AnnotationKind = 'description' | 'edge-label' | 'spec-link' | 'gap-link' | 'entry-point'
  | 'group-title' | 'step-title' | 'narration' | 'answer';
export interface Citation { node?: string; path?: string; startLine?: number; endLine?: number }
export interface Annotation {
  id: number; kind: AnnotationKind; target: string; commit: string; contentHash: string;
  text: string; data: Record<string, unknown>; citations: Citation[];
  author: 'agent' | 'reviewer'; status: 'active' | 'accepted' | 'rejected'; createdAt: number;
}
export interface Question { id: number; target: string; commit: string; text: string; createdAt: number }
export interface AnnotationStore {
  /** Supersedes an older active row of the same kind+target (+ data.item for spec-link). */
  add(a: Omit<Annotation, 'id' | 'createdAt' | 'status'>): Annotation;
  list(filter?: { kind?: AnnotationKind; target?: string; status?: Annotation['status'] }): Annotation[];
  setStatus(id: number, status: 'accepted' | 'rejected'): Annotation;
  /** key = data.item for spec-link, data.to for gap-link. */
  wasRejected(kind: AnnotationKind, target: string, key: string): boolean;
  addQuestion(target: string, commit: string, text: string): Question;
  questions(): (Question & { answer: Annotation | null })[];
}

// These tables are not derived from the index, so an INDEX_VERSION rebuild must never drop them.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, target TEXT NOT NULL, commit_sha TEXT NOT NULL,
  content_hash TEXT NOT NULL, text TEXT NOT NULL, data_json TEXT NOT NULL, citations_json TEXT NOT NULL,
  author TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS annotations_target ON annotations (target, kind);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, commit_sha TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL
);
`;

type Row = {
  id: number; kind: AnnotationKind; target: string; commit_sha: string; content_hash: string; text: string;
  data_json: string; citations_json: string; author: Annotation['author']; status: string; created_at: number;
};

const toAnnotation = (r: Row): Annotation => ({
  id: r.id, kind: r.kind, target: r.target, commit: r.commit_sha, contentHash: r.content_hash, text: r.text,
  data: JSON.parse(r.data_json) as Record<string, unknown>, citations: JSON.parse(r.citations_json) as Citation[],
  author: r.author, status: r.status as Annotation['status'], createdAt: r.created_at,
});

const keyField = (kind: AnnotationKind): string | null => (kind === 'spec-link' ? 'item' : kind === 'gap-link' ? 'to' : null);

export function openAnnotations(db: DatabaseSync): AnnotationStore {
  db.exec(SCHEMA);
  const byId = (id: number): Annotation => {
    const r = db.prepare('SELECT * FROM annotations WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new Error(`no such annotation: ${id}`);
    return toAnnotation(r);
  };

  return {
    add(a) {
      db.exec('BEGIN');
      try {
        if (a.kind === 'spec-link') {
          db.prepare("UPDATE annotations SET status = 'superseded' WHERE kind = ? AND target = ? AND status = 'active' AND json_extract(data_json, '$.item') IS ?")
            .run(a.kind, a.target, (a.data.item as string | undefined) ?? null);
        } else {
          db.prepare("UPDATE annotations SET status = 'superseded' WHERE kind = ? AND target = ? AND status = 'active'").run(a.kind, a.target);
        }
        const res = db.prepare(`INSERT INTO annotations
          (kind, target, commit_sha, content_hash, text, data_json, citations_json, author, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`)
          .run(a.kind, a.target, a.commit, a.contentHash, a.text, JSON.stringify(a.data), JSON.stringify(a.citations), a.author, Date.now());
        const out = byId(Number(res.lastInsertRowid));
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    list(filter) {
      const where = ["status != 'superseded'"];
      const params: string[] = [];
      if (filter?.kind !== undefined) { where.push('kind = ?'); params.push(filter.kind); }
      if (filter?.target !== undefined) { where.push('target = ?'); params.push(filter.target); }
      if (filter?.status !== undefined) { where.push('status = ?'); params.push(filter.status); }
      return (db.prepare(`SELECT * FROM annotations WHERE ${where.join(' AND ')} ORDER BY id`).all(...params) as Row[]).map(toAnnotation);
    },
    setStatus(id, status) {
      byId(id);
      db.prepare('UPDATE annotations SET status = ? WHERE id = ?').run(status, id);
      return byId(id);
    },
    wasRejected(kind, target, key) {
      const field = keyField(kind);
      if (field === null) return false;
      return db.prepare(`SELECT 1 FROM annotations WHERE kind = ? AND target = ? AND status = 'rejected' AND json_extract(data_json, '$.${field}') = ?`)
        .get(kind, target, key) !== undefined;
    },
    addQuestion(target, commit, text) {
      const createdAt = Date.now();
      const res = db.prepare('INSERT INTO questions (target, commit_sha, text, created_at) VALUES (?, ?, ?, ?)').run(target, commit, text, createdAt);
      return { id: Number(res.lastInsertRowid), target, commit, text, createdAt };
    },
    questions() {
      const rows = db.prepare('SELECT id, target, commit_sha, text, created_at FROM questions ORDER BY id').all() as
        { id: number; target: string; commit_sha: string; text: string; created_at: number }[];
      return rows.map((q) => {
        const a = db.prepare("SELECT * FROM annotations WHERE kind = 'answer' AND target = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
          .get(`question:${q.id}`) as Row | undefined;
        return { id: q.id, target: q.target, commit: q.commit_sha, text: q.text, createdAt: q.created_at, answer: a ? toAnnotation(a) : null };
      });
    },
  };
}
