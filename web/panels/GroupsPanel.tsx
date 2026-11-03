import { useEffect, useMemo, useState } from 'react';
import { getGroups, type GraphView, type GroupDto, type GroupsDto, type StepDto } from '../api.ts';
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

const MAX_ITEM_LINKS = 30;
/** Each item as a button that opens its detail, whether or not the canvas shows it. */
function ItemLinks({ items, onOpen }: { items: { id: string; name: string }[]; onOpen(id: string): void }) {
  return (
    <div className="rc-items">
      {items.slice(0, MAX_ITEM_LINKS).map((i) => <button key={i.id} className="rc-link" title={i.id} onClick={() => onOpen(i.id)}>{i.name}</button>)}
      {items.length > MAX_ITEM_LINKS && <span className="rc-meta"> +{items.length - MAX_ITEM_LINKS} more</span>}
    </div>
  );
}

export interface GroupsPanelProps {
  /** Bumped by live events; refetches the groups. */
  rev: number;
  headSha: string;
  /** The current canvas view, to tell whether a step's nodes are shown. */
  view: GraphView | null;
  stepThrough: boolean;
  /** Nodes to light on the canvas (others dim), or null for none. */
  onLit(nodes: Set<string> | null): void;
  /** Nodes to fit the canvas to, or null. */
  onFit(nodes: string[] | null): void;
  /** Opens the detail panel for an item, even when it is not on the canvas (e.g. removed code). */
  onOpen(id: string): void;
  /** Changes when the app clears the highlight; drops the panel's own pick. */
  resetKey?: number;
}

/** Change groups and review steps (§8.8 aid 2), and step-through mode (§8.9). All agent text renders as React text. */
export function GroupsPanel({ rev, headSha, view, stepThrough, onLit, onFit, onOpen, resetKey = 0 }: GroupsPanelProps) {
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

  // Step-through: light and fit the current step. Keyed on the step's key and items, not object identity,
  // so a live refetch that changes nothing does not flicker or refit. Leaving the mode clears both.
  const stepKey = current?.key ?? null;
  const itemsKey = current?.items.join('\0') ?? '';
  const shown = !view || !current || current.items.some((id) => view.nodes.some((n) => n.id === id));
  useEffect(() => {
    setPicked(null);
  }, [stepThrough, resetKey]);
  useEffect(() => {
    if (!stepThrough || stepKey === null || !current) return;
    onLit(shown ? stepFocus(current) : null);
    onFit(current.items);
    return () => { onLit(null); onFit(null); };
  }, [stepThrough, stepKey, itemsKey, shown]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const symItem = current?.items.find((id) => id.startsWith('sym:'));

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
        {!shown && <p className="rc-missing" role="status">Not shown in this view (other layer or hidden).</p>}
        {current.range && symItem !== undefined && <DiffView key={current.key} id={symItem} range={current.range} />}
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
              {picked === g.key && <ItemLinks items={g.items} onOpen={onOpen} />}
              <ul>
                {gsteps.map((s) => (
                  <li key={s.key}>
                    <button className={`rc-link${picked === s.key ? ' rc-picked' : ''}`} onClick={() => pick(s.key, s.items)}>
                      {seen.has(s.key) && '✓ '}{s.title ?? itemNames(g.items.filter((i) => s.items.includes(i.id)))}
                    </button>
                    {s.title !== null && <span className="rc-badge">AI</span>}
                    <ItemLinks items={s.items.map((id) => ({ id, name: g.items.find((i) => i.id === id)?.name ?? id.replace(/^[a-z]+:/, '').replace(/^[^#]*#/, '') }))} onOpen={onOpen} />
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
