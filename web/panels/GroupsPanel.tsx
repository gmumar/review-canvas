import { useEffect, useMemo, useState } from 'react';
import { getGroups, type GroupDto, type GroupsDto, type StepDto } from '../api.ts';
import { DiffView } from './DiffView.tsx';
import { move, seenKey, stepFocus, stepLabel } from '../steps/step-state.ts';

const groupLabel = (g: GroupDto): string => g.title ?? g.class;
const itemNames = (items: { name: string }[]): string => items.map((i) => i.name).join(', ');

function readSeen(headSha: string): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(seenKey(headSha)) ?? '[]') as string[]); } catch { return new Set(); }
}
function writeSeen(headSha: string, seen: Set<string>): void {
  try { localStorage.setItem(seenKey(headSha), JSON.stringify([...seen])); } catch { /* storage unavailable: ticks last for this session only */ }
}

export interface GroupsPanelProps {
  /** Bumped by live events; refetches the groups. */
  rev: number;
  headSha: string;
  stepThrough: boolean;
  /** Nodes to light on the canvas (others dim), or null for none. */
  onLit(nodes: Set<string> | null): void;
  /** Nodes to fit the canvas to, or null. */
  onFit(nodes: string[] | null): void;
}

/** Change groups and review steps (§8.8 aid 2), and step-through mode (§8.9). All agent text renders as React text. */
export function GroupsPanel({ rev, headSha, stepThrough, onLit, onFit }: GroupsPanelProps) {
  const [data, setData] = useState<GroupsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [seen, setSeen] = useState<Set<string>>(() => readSeen(headSha));

  useEffect(() => {
    let live = true;
    getGroups().then((d) => { if (live) { setData(d); setError(null); } }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [rev]);
  useEffect(() => { setSeen(readSeen(headSha)); }, [headSha]);

  const steps = data?.steps ?? [];
  const state = useMemo(() => ({ steps, index: Math.min(index, Math.max(0, steps.length - 1)) }), [steps, index]);
  const current: StepDto | undefined = steps[state.index];

  const toggleSeen = (key: string): void => {
    const next = new Set(seen);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSeen(next);
    writeSeen(headSha, next);
  };

  // Step-through: light and fit the current step; leaving the mode clears both.
  useEffect(() => {
    if (!stepThrough || !current) return;
    onLit(stepFocus(current));
    onFit(current.items);
    return () => { onLit(null); onFit(null); };
  }, [stepThrough, current, onLit, onFit]);

  useEffect(() => {
    if (!stepThrough) return;
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'ArrowRight') setIndex(move(state, 1).index);
      else if (e.key === 'ArrowLeft') setIndex(move(state, -1).index);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepThrough, state]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (data === null) return <div className="placeholder">Loading…</div>;

  if (stepThrough) {
    if (!current) return <div className="placeholder">No steps.</div>;
    return (
      <section className="rc-steps" aria-label="Step through">
        <div className="rc-stepbar">
          <button onClick={() => setIndex(move(state, -1).index)} disabled={state.index === 0} aria-label="Previous step">Prev</button>
          <strong role="status">{stepLabel(state)}</strong>
          <button onClick={() => setIndex(move(state, 1).index)} disabled={state.index === steps.length - 1} aria-label="Next step">Next</button>
        </div>
        <h3>{current.title ?? current.items.map((id) => id.replace(/^sym:/, '').replace(/^[^#]*#/, '')).join(', ')}
          {current.title !== null && <span className="rc-badge">AI</span>}</h3>
        {current.after !== null && <p><span className="rc-badge">AI</span> After this step: {current.after}</p>}
        <label><input type="checkbox" checked={seen.has(current.key)} onChange={() => toggleSeen(current.key)} /> Seen</label>
        {current.range && current.items[0] !== undefined && (
          <DiffView key={`${current.key}`} id={current.items[0]} range={current.range} />
        )}
      </section>
    );
  }

  const pick = (key: string, items: string[]): void => {
    if (picked === key) { setPicked(null); onLit(null); return; }
    setPicked(key);
    onLit(new Set(items));
  };

  return (
    <section className="rc-groups">
      {data.groups.length === 0 && <p className="rc-missing">No change groups.</p>}
      <ul>
        {data.groups.map((g) => {
          const gsteps = steps.filter((s) => s.group === g.id);
          return (
            <li key={g.key}>
              <button className={`rc-group${picked === g.key ? ' rc-picked' : ''}`} aria-pressed={picked === g.key}
                onClick={() => pick(g.key, g.items.map((i) => i.id))}>
                {groupLabel(g)}{g.mechanical && ` ×${g.mechanical.count}`}
              </button>
              {g.title !== null && <span className="rc-badge">AI</span>}
              {g.stale && <span className="rc-meta"> (stale)</span>}
              <ul>
                {gsteps.map((s) => (
                  <li key={s.key}>
                    <button className={`rc-link${picked === s.key ? ' rc-picked' : ''}`} onClick={() => pick(s.key, s.items)}>
                      {seen.has(s.key) && '✓ '}{s.title ?? itemNames(g.items.filter((i) => s.items.includes(i.id)))}
                    </button>
                    {s.title !== null && <span className="rc-badge">AI</span>}
                    {s.after !== null && <div className="rc-meta">after this step: {s.after}</div>}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
