import { EventEmitter } from 'node:events';
import { contentHash, isStale } from '../annotations/hash.ts';
import { openAnnotations, type Annotation, type AnnotationStore, type Question } from '../annotations/store.ts';
import { analyzeStack, type StackAnalysis } from '../analysis/analyze.ts';
import type { ChangeGroup } from '../analysis/groups.ts';
import type { ReadingOrder } from '../analysis/reading.ts';
import type { ReviewStep } from '../analysis/steps.ts';
import { loadReviewConfig, type Config } from '../config/config.ts';
import { baseFor, defaultBase } from '../stack/ancestry.ts';
import { traceFlow } from '../flow/trace.ts';
import { openRepo, type Repo } from '../git/repo.ts';
import { loadGraph, type CommitGraph } from '../graph/load.ts';
import { validateWrite, type Verdict, type WriteRequest } from '../grounding/validate.ts';
import type { SpecItem } from '../spec/parse.ts';
import type { SpecLink } from '../spec/link.ts';
import type { GhRunner } from '../stack/github.ts';
import { storePathFor } from '../store/location.ts';
import { openStore, type Store } from '../store/store.ts';
import { gapKey, groupKey, stepKey } from './keys.ts';

export { gapKey, groupKey, stepKey };

export type SpecStatus = 'covered' | 'not-touched' | 'possibly-contradicted';
export type AiSpecLink = Omit<SpecLink, 'trust'> & { trust: 'ai'; annotationId: number; status: 'active' | 'accepted'; relation: 'implements' | 'contradicts'; stale: boolean };

export interface ReviewSession {
  repo: Repo; store: Store; cfg: Config; analysis: StackAnalysis; head: CommitGraph; base: CommitGraph;
  specPath: string | null; annotations: AnnotationStore;
  /** Events: 'annotation', 'question', 'selection'. */
  events: EventEmitter;
  selection: { nodes: string[] } | null;
  lineCounts: Map<string, number>;
  /** Async because line counts of cited files are read from blobs before validating. */
  write(w: WriteRequest, author?: 'agent' | 'reviewer'): Promise<Verdict & { annotation?: Annotation }>;
  ask(target: string, text: string): Question;
  review(id: number, status: 'accepted' | 'rejected'): Annotation;
  /** Sets the reviewer's selection and emits 'selection'. */
  select(nodes: string[]): void;
  /** Active and accepted annotations of any kind on a target, with staleness. */
  annotationsFor(target: string): (Annotation & { stale: boolean })[];
  groupsView(): (ChangeGroup & { key: string; title: string | null; stale: boolean })[];
  stepsView(): (ReviewStep & { key: string; title: string | null; after: string | null })[];
  specView(): {
    items: SpecItem[]; links: (SpecLink | AiSpecLink)[];
    status: Record<string, SpecStatus>; notInSpec: string[];
  } | null;
  describe(target: string): { text: string; stale: boolean; author: string } | null;
  close(): void;
}

const lineCount = (text: string): number => {
  if (text === '') return 0;
  const n = text.split('\n').length;
  return text.endsWith('\n') ? n - 1 : n;
};

function gapKeysOf(head: CommitGraph, changed: string[]): string[] {
  const keys: string[] = [];
  for (const id of changed) {
    const kind = head.symbols.get(id)?.kind;
    if (kind !== 'function' && kind !== 'method') continue;
    for (const gap of traceFlow(head, id, 'forward', 1).gaps) keys.push(gapKey(gap));
  }
  return keys;
}

/** Gap keys the session accepts as targets: forward gaps one hop out of each changed function or method. */
export function sessionGapKeys(s: ReviewSession): string[] {
  return gapKeysOf(s.head, s.analysis.changed);
}

function pathOfTarget(g: CommitGraph, id: string): string | null {
  if (id.startsWith('sym:')) return g.symbols.get(id)?.path ?? null;
  if (id.startsWith('file:')) return id.slice(5);
  return null;
}

export async function openSession(opts: {
  repoDir: string; top: string; base?: string; specPath?: string; fetch: boolean; gh: GhRunner;
  configFile?: string; order?: ReadingOrder;
  /** Names the top layer when `top` is a sha (a snapshot or a fetched PR head) rather than a branch. */
  topLabel?: string;
}): Promise<ReviewSession> {
  const repo = await openRepo(opts.repoDir);
  const { cfg, note } = await loadReviewConfig(repo.dir, {
    file: opts.configFile, top: opts.top, base: await baseFor(repo, opts.top, opts.base ?? (await defaultBase(repo))),
  });
  const store = openStore(await storePathFor(repo.dir));
  try {
    const analysis = await analyzeStack(repo, store, {
      top: opts.top, base: opts.base, fetch: opts.fetch, gh: opts.gh, specPath: opts.specPath, cfg, order: opts.order ?? 'steps',
    });
    if (note !== null) analysis.report.notes.push(note);
    const top = analysis.report.layers.at(-1);
    if (opts.topLabel !== undefined && top) top.branch = opts.topLabel;
    return buildSession({ repo, store, cfg, analysis, specPath: opts.specPath ?? null });
  } catch (err) {
    store.close();
    throw err;
  }
}

function buildSession(a: { repo: Repo; store: Store; cfg: Config; analysis: StackAnalysis; specPath: string | null }): ReviewSession {
  const { repo, store, cfg, analysis } = a;
  const { layers } = analysis.report;
  const head = loadGraph(store, layers.length > 0 ? layers[layers.length - 1]!.headSha : analysis.report.base.sha);
  const base = loadGraph(store, analysis.report.base.sha);
  const annotations = openAnnotations(store.db);
  const events = new EventEmitter();
  events.setMaxListeners(100);
  const lineCounts = new Map<string, number>();
  const specItems = new Set((analysis.spec?.items ?? []).map(i => i.id));

  const groupKeys = analysis.groups.map(g => groupKey(g.items.map(i => i.id)));
  const stepKeys = analysis.steps.map(s => stepKey(s.items, s.range));
  const gapKeys = gapKeysOf(head, analysis.changed);
  const validTargets = (): Set<string> => new Set([
    ...analysis.areas.map(ar => ar.id), ...groupKeys, ...stepKeys, ...gapKeys,
    ...annotations.questions().map(q => `question:${q.id}`),
  ]);

  const latest = (kind: 'group-title' | 'step-title', key: string): Annotation | undefined =>
    annotations.list({ kind, target: key }).filter(x => x.status !== 'rejected').at(-1);

  const spec = analysis.spec;
  const relationOf = (x: Annotation): 'implements' | 'contradicts' => (x.data.relation === 'contradicts' ? 'contradicts' : 'implements');

  return {
    repo, store, cfg, analysis, head, base, specPath: a.specPath, annotations, events, selection: null, lineCounts,

    async write(w, author = 'agent') {
      // Group and step writes cite no code themselves: for validation only, ground them in the items they cover.
      let checked = w;
      if (w.target.startsWith('group:') || w.target.startsWith('step:')) {
        const ids = w.target.startsWith('group:')
          ? analysis.groups.filter((_, i) => groupKeys[i] === w.target).flatMap(g => g.items.map(i => i.id))
          : analysis.steps.filter((_, i) => stepKeys[i] === w.target).flatMap(st => st.items);
        const implied = ids.filter(id => head.symbols.has(id)).map(id => ({ node: id }));
        if (implied.length > 0) checked = { ...w, citations: [...w.citations, ...implied] };
      }
      const paths = new Set<string>();
      for (const c of checked.citations) if (c.path !== undefined) paths.add(c.path);
      const own = pathOfTarget(head, w.target);
      if (own !== null) paths.add(own);
      const wanted = [...paths].filter(p => !lineCounts.has(p)).flatMap((p) => {
        const f = head.files.find(x => x.path === p);
        return f ? [{ path: p, sha: f.blobSha }] : [];
      });
      if (wanted.length > 0) {
        const byBlob = new Map<string, string[]>();
        for (const x of wanted) byBlob.set(x.sha, [...(byBlob.get(x.sha) ?? []), x.path]);
        for await (const b of repo.readBlobs([...byBlob.keys()])) {
          const n = lineCount(b.content.toString('utf8'));
          for (const p of byBlob.get(b.sha) ?? []) lineCounts.set(p, n);
        }
      }

      const verdict = validateWrite({ g: head, specItems, validTargets: validTargets(), annotations, lineCounts }, checked);
      if (!verdict.ok) return verdict;
      const hash = contentHash(head, w.target);
      if (hash === null) return { ok: false, reason: `cannot hash ${w.target}` };
      const data: Record<string, unknown> = { ...w.data };
      if (w.link) { data.item ??= w.link.from; data.to ??= w.link.to; }
      if (w.kind === 'spec-link' && data.relation === undefined) data.relation = 'implements';
      const annotation = annotations.add({
        kind: w.kind, target: w.target, commit: head.commit, contentHash: hash,
        text: w.text, data, citations: w.citations, author,
      });
      events.emit('annotation', annotation);
      return { ok: true, annotation };
    },

    ask(target, text) {
      const q = annotations.addQuestion(target, head.commit, text);
      events.emit('question', q);
      return q;
    },

    review(id, status) {
      const updated = annotations.setStatus(id, status);
      events.emit('annotation', updated);
      return updated;
    },

    select(nodes) {
      this.selection = { nodes };
      events.emit('selection', this.selection);
    },

    annotationsFor(target) {
      return annotations.list({ target }).filter(x => x.status !== 'rejected').map(x => ({ ...x, stale: isStale(head, x) }));
    },

    groupsView() {
      return analysis.groups.map((g, i) => {
        const key = groupKeys[i]!;
        const t = latest('group-title', key);
        return { ...g, key, title: t?.text ?? null, stale: t ? isStale(head, t) : false };
      });
    },

    stepsView() {
      return analysis.steps.map((s, i) => {
        const key = stepKeys[i]!;
        const t = latest('step-title', key);
        return { ...s, key, title: t?.text ?? null, after: typeof t?.data.after === 'string' ? t.data.after : null };
      });
    },

    specView() {
      if (!spec) return null;
      const live = annotations.list({ kind: 'spec-link' }).filter(x => x.status !== 'rejected');
      const links: (SpecLink | AiSpecLink)[] = [...spec.links];
      const status: Record<string, SpecStatus> = { ...spec.status };
      const reached = new Set<string>();
      for (const x of live) {
        const item = typeof x.data.item === 'string' ? x.data.item : null;
        if (item === null || !specItems.has(item) || contentHash(head, x.target) === null) continue;
        const relation = relationOf(x);
        links.push({ item, target: x.target, via: 'symbol', trust: 'ai', evidence: x.text, annotationId: x.id, status: x.status as 'active' | 'accepted', relation, stale: isStale(head, x) });
        if (relation === 'contradicts') status[item] = 'possibly-contradicted';
        else reached.add(x.target);
      }
      return { items: spec.items, links, status, notInSpec: spec.notInSpec.filter(id => !reached.has(id)) };
    },

    describe(target) {
      const x = annotations.list({ kind: 'description', target }).filter(d => d.status !== 'rejected').at(-1);
      return x ? { text: x.text, stale: isStale(head, x), author: x.author } : null;
    },

    close() {
      store.close();
    },
  };
}
