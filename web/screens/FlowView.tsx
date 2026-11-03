import { Fragment, useEffect, useMemo, useState } from 'react';
import { getTrace, type FlowPathDto, type TraceCompareDto } from '../api.ts';
import { pathOfSymbol } from '../flow/flow-state.ts';
import { chainOf, labelOfSymbol } from './flow-chain.ts';

export interface FlowViewProps {
  start: string;
  dir: 'forward' | 'backward';
  /** Opens a function's focus screen. */
  onOpen: (id: string) => void;
}

const Arrow = ({ ai, back }: { ai?: boolean; back?: boolean }) => (
  <span className={`fl-arrow${ai ? ' ai' : ''}${back ? ' back' : ''}`} aria-hidden="true"><span className="fl-line" /><svg width="8" height="10" viewBox="0 0 8 10" fill="currentColor"><path d="M0 0 8 5 0 10z" /></svg></span>
);

export function FlowView({ start, dir, onOpen }: FlowViewProps) {
  const [cmp, setCmp] = useState<{ key: string; data: TraceCompareDto } | { key: string; error: string } | null>(null);
  const [view, setView] = useState<'after' | 'before'>('after');
  const key = `${start}|${dir}`;
  useEffect(() => {
    let alive = true;
    getTrace(start, dir, true).then(
      (data) => { if (alive) setCmp({ key, data }); },
      (e: unknown) => { if (alive) setCmp({ key, error: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { alive = false; };
  }, [key, start, dir]);

  const ready = cmp !== null && cmp.key === key ? cmp : null;
  const data = ready !== null && 'data' in ready ? ready.data : null;
  const path: FlowPathDto | null = data === null ? null : data[view];
  const chain = useMemo(() => {
    if (data === null || path === null) return [];
    const changed = new Set(data.diff.nodes.filter((n) => n.state !== 'same').map((n) => n.id));
    return chainOf(path, changed);
  }, [data, path]);

  if (ready !== null && 'error' in ready) return <div className="screen-error" role="alert"><strong>Could not trace this function.</strong><p>{ready.error}</p></div>;
  if (path === null) return <div className="placeholder">Loading…</div>;

  // An arrow only joins two cards the trace really links; a branch starts a new run with a plain gap.
  const edgeKeys = new Set(path.edges.map((e) => `${e.src}>${e.dst}`));
  const linked = (a: string, b: string): boolean => edgeKeys.has(`${a}>${b}`) || edgeKeys.has(`${b}>${a}`);
  const gapsAt = (id: string) => path.gaps.filter((g) => g.at === id);
  const arrow = dir === 'forward' ? 'Calls flow forward from' : 'Callers lead back from';
  return (
    <section className="fl" aria-label="Flow">
      <div className="fl-bar">
        <p className="fl-title">{arrow} <strong className="fl-start">{labelOfSymbol(start)}</strong></p>
        <div className="fl-toggle" role="group" aria-label="Version">
          <button aria-pressed={view === 'before'} onClick={() => setView('before')}>Before</button>
          <button aria-pressed={view === 'after'} onClick={() => setView('after')}>After</button>
        </div>
      </div>
      <div className="fl-chain">
        {chain.map((n, i) => (
          <Fragment key={n.id}>
            {i > 0 && (linked(chain[i - 1]!.id, n.id) ? <Arrow ai={n.trust === 'ai'} back={dir === 'backward'} /> : <span className="fl-branch" />)}
            <button className={`fl-card${n.trust === 'ai' ? ' ai' : ''}${n.id === start ? ' is-start' : ''}`} onClick={() => onOpen(n.id)}>
              <span className="fl-name">{n.label}</span>
              <span className="fl-sub">{n.file}{n.changed ? ' · changed' : ''}</span>
            </button>
            {gapsAt(n.id).map((g) => (
              <Fragment key={g.key}>
                <Arrow ai={g.filled !== null} back={dir === 'backward'} />
                {g.filled !== null
                  ? <button className="fl-card ai" onClick={() => onOpen(g.filled!.to)}>
                      <span className="fl-name">{labelOfSymbol(g.filled.to)}</span>
                      <span className="fl-sub">{pathOfSymbol(g.filled.to)} · link inferred by AI</span>
                    </button>
                  : <span className="fl-gap" title={`${g.path}:${g.line}`}>{g.kind === 'no-callers' ? 'no caller found' : g.name} · needs agent</span>}
              </Fragment>
            ))}
          </Fragment>
        ))}
      </div>
      {chain.length === 1 && path.gaps.length === 0 && <p className="fl-empty">{dir === 'forward' ? 'This function calls nothing else in the code.' : 'Nothing calls this function.'}</p>}
    </section>
  );
}
