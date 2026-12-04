import { useEffect, useRef } from 'react';
import type { LayersParam } from '../api.ts';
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
  /** Branch and PR of each entry in `prs`, for the tab names. */
  prInfo?: { branch: string; pr: { number: number; title: string } | null }[];
  onLayers: (l: LayersParam) => void;
  /** Whether a selected PR also shows the PRs below it (layers `upto:n`). */
  earlier: boolean;
  onEarlier: (on: boolean) => void;
  stepBar: StepBar | null;
  /** No changes to review: the branch opened to explore. The review controls are hidden. */
  explore?: string | null;
  /** Number of review steps; none disables the start button. */
  steps: number;
  /** Number of flows, shown in the start button's tooltip. */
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
  /** The compare chip text (e.g. `main ← filings`); null hides the chip. */
  compareLabel?: string | null;
  onCompare?: () => void;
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

/** Tab text for the i-th PR: the PR number when there is one, else the branch; the tooltip adds the title. */
function prName(p: TopBarProps, i: number): { label: string; tip: string } {
  const info = p.prInfo?.[i];
  if (!info) return { label: `PR ${i + 1}`, tip: `PR ${i + 1}` };
  return { label: info.pr ? `#${info.pr.number}` : info.branch, tip: `PR ${i + 1}: ${info.branch}${info.pr ? ` — ${info.pr.title}` : ''}` };
}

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
      {p.stepBar === null && p.compareLabel != null && <button className="cmp-chip" title="Change what to compare" onClick={p.onCompare}>{p.compareLabel}</button>}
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
          {p.prs.map((index, i) => <option key={`o${index}`} value={`one:${index}`} title={prName(p, i).tip}>{prName(p, i).label}</option>)}
          {p.prs.slice(1).map((index, i) => <option key={`u${index}`} value={`upto:${index}`} title={prName(p, i + 1).tip}>Up to {p.prInfo?.[i + 1]?.branch ?? `PR ${i + 2}`}</option>)}
        </select>
      )}
      {/* One PR is the whole stack: no tabs to choose between. */}
      {p.stepBar === null && p.prs.length > 1 && p.prs.length <= COMPACT_AFTER && (
        <div className="seg" role="group" aria-label="Stack layer">
          {p.prs.map((index, i) => {
            const id: LayersParam = `one:${index}`;
            return <button key={id} aria-pressed={p.layers === id || p.layers === `upto:${index}`} title={prName(p, i).tip} onClick={() => p.onLayers(id)}><span className="pr-name">{prName(p, i).label}</span></button>;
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
        ? <button className="start" onClick={p.onStart} disabled={p.steps === 0} title={`${p.flows} ${p.flows === 1 ? 'flow' : 'flows'}`}>
            <span>Start review <span className="start-n">· {p.steps} {p.steps === 1 ? 'step' : 'steps'}</span></span>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><path d="M4 2.5v9l7.5-4.5z" /></svg>
          </button>
        : <div className="stepbar">
            {p.stepBar.story !== null && <ReviewedMark reviewed={p.stepBar.reviewed} title={p.stepBar.story} onToggle={p.onToggleReviewed} />}
            <button className="stepbar-story" title="Pick another flow" onClick={p.onPickFlow}>{p.stepBar.story ?? 'All flows'} <Chevron /></button>
            <span className="stepbar-n">Step <strong>{p.stepBar.index + 1} of {p.stepBar.total}</strong></span>
            {p.stepBar.title !== null && <span className="stepbar-title" title={p.stepBar.title}>{p.stepBar.title}</span>}
            <span className="progress" role="progressbar" aria-label="Step progress" aria-valuemin={1} aria-valuemax={p.stepBar.total} aria-valuenow={p.stepBar.index + 1}>
              <span className="progress-fill" style={{ width: `${((p.stepBar.index + 1) / p.stepBar.total) * 100}%` }} />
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
