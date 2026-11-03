import { Fragment, useEffect, useMemo, useState } from 'react';
import { getTrace, type FlowPathDto, type TraceCompareDto } from '../api.ts';
import { pathOfSymbol } from '../flow/flow-state.ts';
import { chainOf, defaultView, labelOfSymbol, withHeadIds } from './flow-chain.ts';

export interface FlowViewProps {
  start: string;
  dir: 'forward' | 'backward';
  /** Opens a function's focus screen. */
  onOpen: (id: string) => void;
  /** Changes when annotations change (agent notes), so the trace is fetched again. */
  rev?: number;
}

type View = 'after' | 'before';

/** `left` points the arrow at the card before it; otherwise at the card after it. */
const Arrow = ({ ai, left }: { ai?: boolean; left?: boolean }) => (
  <span className={`fl-arrow${ai ? ' ai' : ''}${left ? ' back' : ''}`} aria-hidden="true"><span className="fl-line" /><svg width="8" height="10" viewBox="0 0 8 10" fill="currentColor"><path d="M0 0 8 5 0 10z" /></svg></span>
);

export function FlowView({ start, dir, onOpen, rev = 0 }: FlowViewProps) {
  const [cmp, setCmp] = useState<{ key: string; data: TraceCompareDto } | { key: string; error: string } | null>(null);
  // The chosen version belongs to one trace; a new start or direction goes back to the default.
  const [picked, setPicked] = useState<{ key: string; view: View } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const key = `${start}|${dir}`;
  useEffect(() => { setOpen(new Set()); }, [key]);
  useEffect(() => {
    let alive = true;
    getTrace(start, dir, true).then(
      (data) => { if (alive) setCmp({ key, data }); },
      (e: unknown) => { if (alive) setCmp({ key, error: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { alive = false; };
  }, [key, start, dir, rev]);

  const ready = cmp !== null && cmp.key === key ? cmp : null;
  const data = ready !== null && 'data' in ready ? ready.data : null;
  const view: View = picked?.key === key ? picked.view : data !== null ? defaultView(data) : 'after';
  const path: FlowPathDto | null = data === null ? null : data[view];
  const chain = useMemo(() => {
    if (data === null || path === null) return [];
    return withHeadIds(chainOf(path, new Set(data.changed)), view === 'before' ? data.headIds : null);
  }, [data, path, view]);

  if (ready !== null && 'error' in ready) return <div className="screen-error" role="alert"><strong>Could not trace this function.</strong><p>{ready.error}</p></div>;
  if (path === null) return <div className="placeholder" role="status" aria-live="polite">Loading…</div>;

  // An arrow follows the real edge: it points from caller to callee whichever way the trace walked.
  const edgeKeys = new Set(path.edges.map((e) => `${e.src}>${e.dst}`));
  const gapsAt = (id: string) => path.gaps.filter((g) => g.at === id);
  const byId = new Map(chain.map((n) => [n.id, n] as const));
  const label = (id: string): string => byId.get(id)?.label ?? labelOfSymbol(id);
  const title = dir === 'forward' ? 'Calls flow forward from' : 'Callers lead back from';
  const toggle = (k: string): void => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const gapLeft = dir === 'backward';
  return (
    <section className="fl" aria-label="Flow">
      <div className="fl-bar">
        <p className="fl-title">{title} <strong className="fl-start">{labelOfSymbol(start)}</strong></p>
        <div className="fl-toggle" role="group" aria-label="Version">
          <button aria-pressed={view === 'before'} onClick={() => setPicked({ key, view: 'before' })}>Before</button>
          <button aria-pressed={view === 'after'} onClick={() => setPicked({ key, view: 'after' })}>After</button>
        </div>
      </div>
      <div className="fl-chain">
        {chain.map((n, i) => {
          const prev = chain[i - 1];
          const joined = prev !== undefined && n.from === prev.id;
          const toNode = edgeKeys.has(`${n.from}>${n.id}`); // caller -> this card
          return (
            <Fragment key={n.id}>
              {i > 0 && (joined
                ? <Arrow ai={n.trust === 'ai'} left={!toNode} />
                : <span className="fl-branch-from">↳ from {label(n.from ?? start)}</span>)}
              {n.head !== null
                ? (
                  <button className={`fl-card${n.trust === 'ai' ? ' ai' : ''}${n.head === start ? ' is-start' : ''}`} onClick={() => onOpen(n.head!)}>
                    <span className="fl-name">{n.label}</span>
                    <span className="fl-sub">{n.file}{n.changed ? ' · changed' : ''}</span>
                  </button>
                )
                : (
                  <span className="fl-card gone" aria-disabled="true">
                    <span className="fl-name">{n.label}</span>
                    <span className="fl-sub">{n.file} · removed</span>
                  </span>
                )}
              {gapsAt(n.id).map((g) => (
                <Fragment key={g.key}>
                  <Arrow ai={g.filled !== null} left={gapLeft} />
                  {g.filled !== null
                    ? <button className="fl-card ai" onClick={() => onOpen(g.filled!.to)}>
                        <span className="fl-name">{labelOfSymbol(g.filled.to)}</span>
                        <span className="fl-sub">{pathOfSymbol(g.filled.to)} · link inferred by AI</span>
                      </button>
                    : <span className="fl-gap-wrap">
                        <button className="fl-gap" aria-expanded={open.has(g.key)} onClick={() => toggle(g.key)}>
                          {g.kind === 'no-callers' ? 'no caller found' : g.name} · needs agent
                        </button>
                        {open.has(g.key) && <span className="fl-gap-detail">{g.kind === 'no-callers' ? 'Nothing in the code calls this' : `Call to ${g.name} could not be resolved`} · {g.path}:{g.line}</span>}
                      </span>}
                </Fragment>
              ))}
            </Fragment>
          );
        })}
      </div>
      {chain.length === 1 && path.gaps.length === 0 && <p className="fl-empty">{dir === 'forward' ? 'This function calls nothing else in the code.' : 'Nothing calls this function.'}</p>}
    </section>
  );
}
