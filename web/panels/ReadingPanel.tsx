import { useEffect, useState } from 'react';
import { getGroups, getReading, type GroupsDto, type ReadingDto, type ReadingOrder } from '../api.ts';

const labelOf = (id: string): string => id.replace(/^sym:/, '').replace(/^file:/, '');

/** The reading path for the chosen order (§8.6). Narration is agent text: labelled "AI", rendered as text. */
export function ReadingPanel({ order, rev, resetKey = 0, onPick }: { order: ReadingOrder; rev: number; resetKey?: number; onPick(id: string | null, stepItems: string[]): void }) {
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => { setPicked(null); }, [resetKey, order]);
  const [data, setData] = useState<ReadingDto | null>(null);
  const [groups, setGroups] = useState<GroupsDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([getReading(order), getGroups()]).then(([d, g]) => { if (live) { setData(d); setGroups(g); setError(null); } }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [order, rev]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (data === null) return <div className="placeholder">Loading…</div>;
  if (data.steps.length === 0) return <p className="rc-missing">Nothing to read.</p>;
  return (
    <ol className="rc-reading">
      {data.steps.map((s, i) => (
        <li key={`${s.step}:${s.id}:${i}`}>
          <button className={`rc-link${picked === `${s.step}:${s.id}:${i}` ? ' rc-picked' : ''}`} aria-pressed={picked === `${s.step}:${s.id}:${i}`} onClick={() => {
            const key = `${s.step}:${s.id}:${i}`;
            if (picked === key) { setPicked(null); onPick(null, []); return; }
            setPicked(key);
            onPick(s.id, groups?.steps.find((x) => x.id === s.step)?.items ?? [s.id]);
          }}>{labelOf(s.id)}</button>
          <span className="rc-meta"> layer {s.layer}</span>
          {s.narration && <div><span className="rc-badge">AI</span> {s.narration.text}</div>}
        </li>
      ))}
    </ol>
  );
}
