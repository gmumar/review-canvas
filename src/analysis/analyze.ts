import { readFile } from 'node:fs/promises';
import { isCollapsed, type Config } from '../config/config.ts';
import type { Repo } from '../git/repo.ts';
import type { Store } from '../store/store.ts';
import type { GhRunner } from '../stack/github.ts';
import { loadStack, type StackReport } from '../stack/load.ts';
import { findRewrites, type Rewrite } from '../stack/rewrites.ts';
import { loadGraph, neighbours } from '../graph/load.ts';
import { parseSpec, type SpecItem } from '../spec/parse.ts';
import { linkSpec, specCoverage, type SpecLink } from '../spec/link.ts';
import { areaEdges, areaOf, buildAreas, type Area, type AreaEdge } from './areas.ts';
import { testEvidence } from './tests.ts';
import { riskSignals, type RiskSignal } from './risk.ts';
import { entryPaths, findEntries, type EntryPoint } from './entries.ts';
import { editSignatures, type GroupLayer } from './mechanical.ts';
import { changeGroups, type ChangeGroup } from './groups.ts';
import { changedLinesByItem, largeSymbolRanges, type ReviewStep, type Story } from './steps.ts';
import { buildStories } from './stories.ts';
import { readingPath, type ReadingOrder, type ReadingStep } from './reading.ts';

export interface LineNos { changed: Record<string, number[]>; removed: Record<string, number[]> }

export interface StackAnalysis {
  report: StackReport;
  areas: Area[]; areaEdges: AreaEdge[];
  changed: string[]; neighbours: Record<string, number>;
  groups: ChangeGroup[]; collapsed: string[];
  steps: ReviewStep[];
  /** Review steps are told as stories, one per entry point; `steps[i].story` indexes this. */
  stories: Story[];
  rewrites: Rewrite[];
  /** Entry points on a call path (up to `maxEntryPaths` per changed symbol) to a changed symbol. */
  entries: EntryPoint[];
  /** `testedBy` covers changed and neighbour ids only. `units` is the number of test units in the repo. */
  tests: { units: number; testedBy: Record<string, { tests: string[]; trust: 'likely' }> };
  risks: Record<string, RiskSignal[]>;
  /** Head-side line numbers the whole stack changed, per path. */
  changedLineNos: Record<string, number[]>;
  /** Old-side removed or changed line numbers per old path (a deleted file counts all its lines). */
  removedLineNos: Record<string, number[]>;
  /** Line numbers per layer, by layer position, only when the stack has more than one layer. `one`: that layer's own diff;
   *  `upto`: base to that layer's head. Head-side numbers are in that layer's head, not the final head. */
  layerLineNos?: { one: LineNos[]; upto: LineNos[] };
  spec?: { items: SpecItem[]; links: SpecLink[]; status: Record<string, 'covered' | 'not-touched'>; notInSpec: string[] };
  readingPath: ReadingStep[];
}

export async function analyzeStack(
  repo: Repo,
  store: Store,
  opts: { top: string; base?: string; fetch: boolean; gh: GhRunner; specPath?: string; cfg: Config; order: ReadingOrder },
): Promise<StackAnalysis> {
  const { cfg } = opts;
  const report = await loadStack(repo, store, { top: opts.top, base: opts.base, fetch: opts.fetch, gh: opts.gh });
  const headSha = report.layers.length > 0 ? report.layers[report.layers.length - 1].headSha : report.base.sha;
  const head = loadGraph(store, headSha);
  const base = loadGraph(store, report.base.sha);

  const areas = buildAreas(head.files.map(f => f.path));
  const edgesOfAreas = areaEdges(head, areaOf(areas));

  // Collapsed files (lock, vendored, generated) are reported in `collapsed` only; nothing else sees them.
  const live = (p: string): boolean => !isCollapsed(p, cfg);
  const allChanges = report.layers.flatMap(l => l.changes).filter(c => live(c.path));
  const changed = [...new Set(allChanges.map(c => c.id).filter(id => head.symbols.has(id)))];
  const near = new Map([...neighbours(head, changed, cfg.neighbourHops)].filter(([id]) => {
    const sym = head.symbols.get(id);
    return !sym || live(sym.path);
  }));

  const groupLayers: GroupLayer[] = report.layers.map(l => ({
    index: l.index, diffBaseSha: l.diffBaseSha, headSha: l.headSha, changes: l.changes,
    changedPaths: store.getChangedPaths(l.diffBaseSha, l.headSha),
  }));
  const liveLayers = groupLayers.map(l => ({ ...l, changes: l.changes.filter(c => live(c.path)), changedPaths: l.changedPaths.filter(live) }));
  const signatures = await editSignatures(repo, store, liveLayers);
  const { groups, collapsed } = changeGroups({ layers: groupLayers, head, base, signatures, cfg });

  const entries = findEntries(store, head, cfg);
  const entryIds = new Set(entries.map(e => e.id));
  const touchedPaths = [...new Set(liveLayers.flatMap(l => [...l.changedPaths, ...l.changes.map(c => c.path)]))];
  const lineNos = await repo.changedLines(report.base.sha, headSha, touchedPaths);
  const goneNos = await repo.removedLines(report.base.sha, headSha, touchedPaths);
  const lineNosOf = async (from: string, to: string): Promise<LineNos> => ({
    changed: Object.fromEntries(await repo.changedLines(from, to, touchedPaths)),
    removed: Object.fromEntries(await repo.removedLines(from, to, touchedPaths)),
  });
  let layerLineNos: StackAnalysis['layerLineNos'];
  if (report.layers.length > 1) {
    const one: LineNos[] = [];
    const upto: LineNos[] = [];
    for (const l of report.layers) {
      one.push(await lineNosOf(l.diffBaseSha, l.headSha));
      upto.push(l.headSha === headSha ? { changed: Object.fromEntries(lineNos), removed: Object.fromEntries(goneNos) } : await lineNosOf(report.base.sha, l.headSha));
    }
    layerLineNos = { one, upto };
  }
  const changedLines = changedLinesByItem(head, groups, lineNos);
  const ranges = await largeSymbolRanges(repo, head, changed, cfg.steps.maxLines, changedLines);
  const { stories, steps } = buildStories({ groups, head, base, entries, ranges, cfg, changedLines });

  const changedOrNear = new Set([...changed, ...near.keys()]);
  const ev = testEvidence(head, cfg, undefined, new Set([...changedOrNear, ...allChanges.map(c => c.id)]));
  const risks = riskSignals(head, allChanges, ev, cfg);
  const reportedEntries = new Set<string>();
  for (const id of changed) for (const p of entryPaths(head, id, entries, cfg.maxEntryPaths)) reportedEntries.add(p.nodes[0]!);

  let spec: StackAnalysis['spec'];
  let specItems: SpecItem[] = [];
  let links: SpecLink[] = [];
  if (opts.specPath) {
    specItems = parseSpec(await readFile(opts.specPath, 'utf8'));
    const texts: { layer: number; text: string }[] = [];
    for (const l of report.layers) {
      for (const text of await repo.commitMessages(l.commits)) texts.push({ layer: l.index, text });
      if (l.pr?.body) texts.push({ layer: l.index, text: l.pr.body });
    }
    const changedSet = new Set(changed);
    links = linkSpec(specItems, {
      paths: head.files.map(f => f.path), symbols: [...head.symbols.values()], changedIds: changedSet, texts,
    });
    const changedPaths = new Set(liveLayers.flatMap(l => l.changedPaths));
    spec = { items: specItems, links, ...specCoverage(specItems, links, changedSet, changedPaths) };
  }

  const path = readingPath({ items: specItems, links, groups, steps, head, entries: entryIds }, opts.order);

  return {
    changedLineNos: Object.fromEntries(lineNos),
    removedLineNos: Object.fromEntries(goneNos),
    ...(layerLineNos ? { layerLineNos } : {}),
    report,
    areas, areaEdges: edgesOfAreas,
    changed, neighbours: Object.fromEntries(near),
    groups, collapsed, steps, stories,
    rewrites: findRewrites(report.layers.map(l => ({ index: l.index, changes: l.changes.filter(c => live(c.path)) }))),
    entries: entries.filter(e => reportedEntries.has(e.id)),
    tests: {
      units: ev.units.length,
      testedBy: Object.fromEntries([...ev.testedBy].filter(([id]) => changedOrNear.has(id)).map(([id, tests]) => [id, { tests, trust: 'likely' as const }])),
    },
    risks: Object.fromEntries(risks),
    ...(spec ? { spec } : {}),
    readingPath: path,
  };
}
