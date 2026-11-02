import { useEffect, useRef, useState } from 'react';
import { getTrace, type FlowPathDto, type Trust } from '../api.ts';
import type { Overlay } from '../canvas/elements.ts';
import { edgeId, flowHighlight } from './flow-state.ts';

/** What the canvas should show for a trace: lit nodes and edges, the before/after overlay, and nodes to reveal. */
export interface FlowView { lit: Set<string>; litEdges: Set<string>; litTrust: Map<string, Trust>; overlay: Overlay | null; reveal: string[] }

type Dir = 'forward' | 'backward';

/** Trace forward/backward from the selected symbol, with a before/after toggle (§8.5, §8.8 aid 1). */
export function FlowControls({ id, onChange }: { id: string; onChange(view: FlowView | null): void }) {
  const [dir, setDir] = useState<Dir | null>(null);
  const [before, setBefore] = useState(false);
  const [path, setPath] = useState<FlowPathDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => { setDir(null); setBefore(false); setPath(null); setError(null); }, [id]);
  useEffect(() => () => onChange(null), [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const seq = ++latest.current; // also invalidates any fetch started for the previous selection
    if (dir === null) { setPath(null); onChange(null); return; }
    const fresh = () => seq === latest.current;
    (async () => {
      if (!before) {
        const p = await getTrace(id, dir);
        if (!fresh()) return;
        const h = flowHighlight(p);
        setPath(p);
        onChange({ lit: h.nodes, litEdges: h.edges, litTrust: h.trust, overlay: null, reveal: p.nodes });
      } else {
        const c = await getTrace(id, dir, true);
        if (!fresh()) return;
        const nodes = new Map(c.diff.nodes.map((n) => [n.id, n.state] as const));
        const edges = new Map(c.diff.edges.map((e) => [edgeId(e.src, e.dst), e.state] as const));
        const trust = new Map(c.diff.edges.map((e) => [edgeId(e.src, e.dst), e.trust] as const));
        setPath(c.after);
        onChange({ lit: new Set(nodes.keys()), litEdges: new Set(edges.keys()), litTrust: trust, overlay: { nodes, edges }, reveal: [...nodes.keys()] });
      }
      setError(null);
    })().catch((e: unknown) => { if (fresh()) { setError(e instanceof Error ? e.message : String(e)); onChange(null); } });
  }, [id, dir, before]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="rc-flow">
      <h3>Flow</h3>
      <div className="rc-flow-buttons">
        <button aria-pressed={dir === 'forward'} onClick={() => setDir(dir === 'forward' ? null : 'forward')}>Trace forward</button>
        <button aria-pressed={dir === 'backward'} onClick={() => setDir(dir === 'backward' ? null : 'backward')}>Trace backward</button>
        <label><input type="checkbox" checked={before} disabled={dir === null} onChange={(e) => setBefore(e.target.checked)} /> Before/after</label>
      </div>
      {before && dir !== null && (
        <div className="rc-meta"><span className="rc-ov-removed-key">removed</span> · <span className="rc-ov-added-key">added</span> · same</div>
      )}
      {error !== null && <div className="error" role="alert">{error}</div>}
      {path !== null && path.gaps.length > 0 && (
        <ul className="rc-gaps">
          {path.gaps.map((g) => (
            <li key={g.key}>
              <span className="rc-gap-link" title="Broken link">⊘</span> {g.name} <span className="rc-meta">{g.path}:{g.line}</span>{' '}
              <span className="rc-chip">needs agent</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
