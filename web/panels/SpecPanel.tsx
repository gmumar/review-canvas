import { useEffect, useState } from 'react';
import { getSpec, postReview, type SpecViewDto } from '../api.ts';
import { subscribe } from '../events.ts';
import { linkedNodes, specTree } from './spec-state.ts';

const STATUS_LABEL = { covered: 'covered', 'not-touched': 'not touched', 'possibly-contradicted': 'possibly contradicted' } as const;

export interface SpecPanelProps {
  /** Item whose linked nodes are lit on the canvas; null clears it. */
  onPick(nodes: Set<string> | null): void;
  /** Items to mark, e.g. those linked to the selected node. */
  highlight: string[];
  /** Changes when the app clears the highlight; drops the panel's own pick. */
  resetKey?: number;
}

export function SpecPanel({ onPick, highlight, resetKey = 0 }: SpecPanelProps) {
  const [spec, setSpec] = useState<SpecViewDto | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setPicked(null); }, [resetKey]);
  const load = () => getSpec().then(setSpec, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => { void load(); }, []);
  useEffect(() => subscribe((e) => { if (e.event === 'annotation') void load(); }), []);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (spec === null) return <div className="placeholder">Loading…</div>;
  if (!('items' in spec)) return <div className="placeholder">No spec loaded — pass --spec &lt;file&gt;</div>;

  const pick = (id: string) => {
    const next = picked === id ? null : id;
    setPicked(next);
    onPick(next === null ? null : linkedNodes(spec, next));
  };
  const review = (id: number, status: 'accepted' | 'rejected') => { postReview(id, status).then(() => load(), (e: unknown) => setError(e instanceof Error ? e.message : String(e))); };
  const hl = new Set(highlight);
  const byId = new Map(spec.items.map((i) => [i.id, i]));

  return (
    <div className="rc-spec">
      <ul className="rc-spec-list">
        {specTree(spec.items).map(({ id, depth, item }) => {
          const status = spec.status[id];
          const ai = spec.links.filter((l) => l.item === id && l.trust === 'ai');
          return (
            <li key={id} style={{ paddingLeft: depth * 12 }} className={hl.has(id) ? 'rc-hl' : undefined}>
              <button className="rc-item" aria-pressed={picked === id} onClick={() => pick(id)}>
                <span>{item.text}</span>
                {status && <span className={`rc-chip rc-status-${status}`}>{STATUS_LABEL[status]}</span>}
              </button>
              {ai.map((l) => 'annotationId' in l && (
                <div key={`${l.target}:${l.annotationId}`} className="rc-ailink">
                  <span className="rc-badge">AI</span> {l.relation} {l.target}{l.stale ? ' (stale)' : ''}
                  {l.status === 'accepted' ? <span className="rc-chip">accepted</span> : (<>
                    <button onClick={() => review(l.annotationId, 'accepted')}>Accept</button>
                    <button onClick={() => review(l.annotationId, 'rejected')}>Reject</button>
                  </>)}
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      <h3>Not in spec</h3>
      {spec.notInSpec.length === 0 ? <p className="rc-meta">Nothing outside the spec.</p> : (
        <ul>{spec.notInSpec.map((n) => <li key={n}>{byId.get(n)?.text ?? n}</li>)}</ul>
      )}
    </div>
  );
}
