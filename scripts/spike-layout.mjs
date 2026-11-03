// Layout spike: build graph views for a real and a synthetic repo, lay them out with ELK, record size and time.
// Usage: node scripts/spike-layout.mjs [scratchDir]   (needs node >= 24; writes only under scratchDir)
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ELK from 'elkjs/lib/elk.bundled.js';
import { openSession } from '../src/session/session.ts';
import { buildView } from '../src/view/graph-view.ts';

const scratch = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'rc-spike-'));
mkdirSync(scratch, { recursive: true });
process.env.REVIEW_CANVAS_HOME = join(scratch, 'home');
const gh = async () => { throw new Error('offline'); };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] }).toString();

/** About `n` source files copied from node_modules, plus a 2-layer fake stack touching some of them. */
function syntheticRepo(n) {
  const dir = join(scratch, 'synthetic');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'T'); git(dir, 'config', 'user.email', 't@example.com'); git(dir, 'config', 'commit.gpgsign', 'false');
  const found = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (found.length >= n) return;
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(js|mjs|ts)$/.test(name) && !name.endsWith('.d.ts') && st.size < 60000) found.push(p);
    }
  };
  walk(new URL('../node_modules', import.meta.url).pathname);
  // node_modules holds fewer files than asked for: reuse them under new directories (copy1/, copy2/, ...).
  const rels = Array.from({ length: Math.min(n, found.length * 4) }, (_, i) => `pkg${i % 40}/copy${Math.floor(i / found.length)}/${found[i % found.length].split('node_modules/').pop()}`);
  rels.forEach((rel, i) => { const to = join(dir, rel); mkdirSync(join(to, '..'), { recursive: true }); cpSync(found[i % found.length], to); });
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'base');
  for (const [layer, from, to] of [[1, 0, 25], [2, 25, 50]]) {
    git(dir, 'checkout', '-q', '-b', `feat-${layer}`);
    for (const rel of rels.slice(from, to)) writeFileSync(join(dir, rel), `${'// layer ' + layer + '\n'}function spike${layer}_${from}() { return ${layer}; }\n`, { flag: 'a' });
    git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', `layer ${layer}`);
  }
  return { dir, top: 'feat-2', files: rels.length };
}

const sizes = (view) => ({ nodes: view.nodes.length, edges: view.edges.length, elements: view.nodes.length + view.edges.length, truncated: view.truncated, jsonKB: Math.round(JSON.stringify(view).length / 1024) });

/** Compound ELK graph: areas contain files contain symbols. */
function toElk(view, options) {
  const byId = new Map(view.nodes.map((n) => [n.id, { id: n.id, width: n.kind === 'symbol' ? 160 : 120, height: n.kind === 'symbol' ? 28 : 40, children: [] }]));
  const roots = [];
  for (const n of view.nodes) {
    const e = byId.get(n.id);
    const parent = n.parent === null ? null : byId.get(n.parent);
    if (parent) parent.children.push(e); else roots.push(e);
  }
  for (const e of byId.values()) if (e.children.length === 0) delete e.children;
  return {
    id: 'root', layoutOptions: options, children: roots,
    edges: view.edges.map((e) => ({ id: e.id, sources: [e.src], targets: [e.dst] })),
  };
}

const elk = new ELK();
const BASE = { 'elk.algorithm': 'layered', 'elk.hierarchyHandling': 'INCLUDE_CHILDREN', 'elk.direction': 'RIGHT', 'elk.spacing.nodeNode': '16', 'elk.layered.spacing.nodeNodeBetweenLayers': '40' };
async function lay(view, extra) {
  const t0 = performance.now();
  await elk.layout(toElk(view, { ...BASE, ...extra }));
  return Math.round(performance.now() - t0);
}

const out = [];
async function measure(name, repoDir, top) {
  const t0 = performance.now();
  const s = await openSession({ repoDir, top, fetch: false, gh });
  const openMs = Math.round(performance.now() - t0);
  const views = {
    level1: buildView(s, { expand: [], layers: { kind: 'stack' } }),
    expandAll: buildView(s, { expand: s.analysis.areas.map((a) => a.id), layers: { kind: 'stack' } }),
  };
  // Grow the expansion area by area until the next step would hit the cap: the largest view that is not truncated.
  const grown = [];
  let best = views.level1;
  for (const a of s.analysis.areas) {
    grown.push(a.id);
    const v = buildView(s, { expand: grown, layers: { kind: 'stack' } });
    if (v.truncated) break;
    best = v;
  }
  views.largestUntruncated = best;
  for (const [vname, view] of Object.entries(views)) {
    const row = { repo: name, view: vname, openSessionMs: openMs, ...sizes(view) };
    row.layoutMs = await lay(view, {});
    row.layoutThoroughness1Ms = await lay(view, { 'elk.layered.thoroughness': '1' });
    out.push(row);
    console.log(JSON.stringify(row));
  }
  s.close();
}

await measure('sample-repo@feature-branch', '/path/to/sample-repo', 'feature-branch');
const syn = syntheticRepo(4000);
await measure(`synthetic(${syn.files} files)`, syn.dir, syn.top);
console.log(JSON.stringify(out, null, 2));
