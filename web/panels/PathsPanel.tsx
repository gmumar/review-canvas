import { useEffect, useState } from 'react';
import { getPaths, getTests, type PathsDto, type TestsDto } from '../api.ts';
import { areaOfPath, edgeId, collapsePath, pathOfSymbol } from '../flow/flow-state.ts';
import type { GraphView } from '../api.ts';

const labelOf = (id: string): string => id.replace(/^sym:/, '').replace(/^[^#]*#/, '').replace(/:[a-z]+(~\d+)?$/, '');

/** "How do you get here" (§8.8 aid 3): entry paths as clickable chains, plus the tests that reach the node. */
export function PathsPanel({ id, view, onPick }: { id: string; view: GraphView | null; onPick(nodes: Set<string>, edges: Set<string>): void }) {
  const [paths, setPaths] = useState<PathsDto | null>(null);
  const [tests, setTests] = useState<TestsDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setPaths(null); setTests(null); setError(null);
    Promise.all([getPaths(id), getTests(id)]).then(
      ([p, t]) => { if (live) { setPaths(p); setTests(t); } },
      (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [id]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (paths === null || tests === null) return <div className="placeholder">Loading…</div>;

  const visible = new Set(view ? view.nodes.map((n) => n.id) : paths.paths.flatMap((p) => p.nodes));
  const areaOf = (n: string): string => (view ? areaOfPath(view, pathOfSymbol(n)) || pathOfSymbol(n) : n);
  const pick = (nodes: string[]): void => {
    onPick(new Set(nodes), new Set(nodes.slice(1).map((n, i) => edgeId(nodes[i]!, n))));
  };

  return (
    <section className="rc-paths">
      <h3>How do you get here</h3>
      {paths.paths.length === 0 && <p className="rc-missing">No entry point reaches this.</p>}
      <ul>
        {paths.paths.map((p, i) => (
          <li key={i}>
            <button className="rc-path" onClick={() => pick(p.nodes)}>
              {collapsePath(p.nodes, visible, areaOf).map((n, j) => (
                <span key={j}>{j > 0 && ' → '}{n.startsWith('area:') ? n.slice(5) : n === '' ? '(hidden)' : labelOf(n)}</span>
              ))}
            </button>
            {p.trust !== 'certain' && <span className="rc-meta"> ({p.trust})</span>}
          </li>
        ))}
      </ul>
      <h3>Tested by <span className="rc-meta">(likely)</span></h3>
      {tests.tests.length === 0
        ? <p className="rc-missing">No test reaches this</p>
        : <ul>{tests.tests.map((t) => <li key={t}>{t}</li>)}</ul>}
    </section>
  );
}
