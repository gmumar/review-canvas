import { useEffect, useRef } from 'react';
import type { LayersParam } from '../api.ts';
import { dots } from '../steps/step-nav.ts';
import { ReviewedMark } from '../steps/ReviewedMark.tsx';

/**
 * `story` names the flow being walked ("From handleSave"), or null when walking every flow. `nextFlow` names the flow
 * the last step's button moves on to, or null.
 */
export interface StepBar { index: number; total: number; title: string | null; story: string | null; nextFlow: string | null; reviewed: boolean }
export interface TopBarProps {
  crumbs: { id: string; label: string }[];
  onCrumb: (id: string) => void;
  /** The current layer selection; `prs` holds the layer index of each PR in the stack. */
  layers: LayersParam;
  prs: number[];
  onLayers: (l: LayersParam) => void;
  /** Whether a selected PR also shows the PRs below it (layers `upto:n`). */
  earlier: boolean;
  onEarlier: (on: boolean) => void;
  stepBar: StepBar | null;
  /** No changes to review: the branch opened to explore. The review controls are hidden. */
  explore?: string | null;
  /** Number of review steps; none disables the start button. */
  steps: number;
  /** Number of flows, shown on the start button. */
  flows: number;
  onStart: () => void;
  onPrev: () => void;
  onNext: () => void;
  onExitSteps: () => void;
  /** Open the flow picker. */
  onPickFlow: () => void;
  onNextFlow: () => void;
  /** Toggle the reviewed mark of the flow being walked. */
  onToggleReviewed: () => void;
  /** Shown at the right end (the hidden-cards chip). */
  extra?: React.ReactNode;
}

const Chevron = ({ dir = 'right' }: { dir?: 'left' | 'right' }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d={dir === 'right' ? 'M4.5 2.5 8 6l-3.5 3.5' : 'M7.5 2.5 4 6l3.5 3.5'} />
  </svg>
);

/** With more PRs than this, the layer control is a select. */
const COMPACT_AFTER = 4;

export function TopBar(p: TopBarProps) {
  const last = p.crumbs.length - 1;
  const crumbsEl = useRef<HTMLElement>(null);
  const crumbKey = p.crumbs.map((c) => c.id).join('/');
  useEffect(() => { const el = crumbsEl.current; if (el) el.scrollLeft = el.scrollWidth; }, [crumbKey]); // the current crumb stays in sight
  const pickLayer = (v: string): void => {
    if (v === 'stack') { p.onLayers('stack'); return; }
    const n = v.slice(v.indexOf(':') + 1);
    p.onLayers(`one:${n}` as LayersParam);
    p.onEarlier(v.startsWith('upto:'));
  };
  return (
    <header className="topbar">
      <div className="logo" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="4" cy="4" r="2" /><circle cx="12" cy="4" r="2" /><circle cx="8" cy="12" r="2" /><path d="M5.2 5.6 7 10.3M10.8 5.6 9 10.3" /></svg>
      </div>
      {p.stepBar === null && <span className="brand">review-canvas</span>}
      <nav className="crumbs" aria-label="Breadcrumb" ref={crumbsEl}>
        {p.crumbs.map((c, i) => (
          <span key={c.id} className="crumb-item">
            {i > 0 && <span className="crumb-sep" aria-hidden="true">{p.stepBar === null ? <Chevron /> : '/'}</span>}
            {i === last
              ? <span className="crumb-cur" aria-current="page" title={c.label}>{c.label}</span>
              : <button className={`crumb${i > 0 ? ' mid' : ''}`} title={c.label} onClick={() => p.onCrumb(c.id)}>{c.label}</button>}
          </span>
        ))}
      </nav>
      {p.stepBar === null && p.prs.length > COMPACT_AFTER && (
        <select className="pr-select" aria-label="Stack layer" value={p.layers} onChange={(e) => pickLayer(e.target.value)}>
          <option value="stack">Whole stack</option>
          {p.prs.map((index, i) => <option key={`o${index}`} value={`one:${index}`}>PR {i + 1}</option>)}
          {p.prs.slice(1).map((index, i) => <option key={`u${index}`} value={`upto:${index}`}>Up to PR {i + 2}</option>)}
        </select>
      )}
      {p.stepBar === null && p.prs.length > 0 && p.prs.length <= COMPACT_AFTER && (
        <div className="seg" role="group" aria-label="Stack layer">
          {p.prs.map((index, i) => {
            const id: LayersParam = `one:${index}`;
            return <button key={id} aria-pressed={p.layers === id || p.layers === `upto:${index}`} onClick={() => p.onLayers(id)}>PR {i + 1}</button>;
          })}
          <button aria-pressed={p.layers === 'stack'} onClick={() => p.onLayers('stack')}>Whole stack</button>
        </div>
      )}
      {p.stepBar === null && p.prs.length <= COMPACT_AFTER && p.layers !== 'stack' && p.layers !== `one:${p.prs[0]}` && p.layers !== `upto:${p.prs[0]}` && (
        <label className="earlier"><input type="checkbox" checked={p.earlier} onChange={(e) => p.onEarlier(e.target.checked)} /> include earlier PRs</label>
      )}
      <div className="grow" />
      {p.explore != null
        ? <span className="explore-tag" title={`No changes to review: browsing ${p.explore} as it is`}>Exploring <strong>{p.explore}</strong> · no changes</span>
        : p.stepBar === null
        ? <button className="start" onClick={p.onStart} disabled={p.steps === 0}>
            <span>Start review <span className="start-n">· {p.flows} {p.flows === 1 ? 'flow' : 'flows'}</span></span>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path d="M4 2.5v9l7.5-4.5z" /></svg>
          </button>
        : <div className="stepbar">
            {p.stepBar.story !== null && <ReviewedMark reviewed={p.stepBar.reviewed} title={p.stepBar.story} onToggle={p.onToggleReviewed} />}
            <button className="stepbar-story" title="Pick another flow" onClick={p.onPickFlow}>{p.stepBar.story ?? 'All flows'} <Chevron /></button>
            <span className="stepbar-n">Step <strong>{p.stepBar.index + 1} of {p.stepBar.total}</strong></span>
            {p.stepBar.title !== null && <span className="stepbar-title" title={p.stepBar.title}>{p.stepBar.title}</span>}
            <span className="dots" aria-hidden="true">
              {dots(p.stepBar).map((d, i) => <span key={i} className={`dot${d === 'done' ? ' done' : d === 'current' ? ' cur' : ''}`} />)}
            </span>
            <button className="sb-prev" aria-label="Previous step" onClick={p.onPrev} disabled={p.stepBar.index === 0}><Chevron dir="left" /></button>
            {p.stepBar.index >= p.stepBar.total - 1 && p.stepBar.nextFlow !== null
              ? <button className="sb-next" title={p.stepBar.nextFlow} onClick={p.onNextFlow}>Next flow <Chevron /></button>
              : <button className="sb-next" onClick={p.onNext} disabled={p.stepBar.index >= p.stepBar.total - 1}>Next step <Chevron /></button>}
            <button className="sb-exit" onClick={p.onExitSteps}>Exit</button>
          </div>}
      {p.extra}
    </header>
  );
}
