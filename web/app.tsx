import { useEffect, useMemo, useState } from 'react';
import { ApiError, getSpec, getStack, type GraphView, type SpecViewDto, type LayersParam, type ReadingOrder, type StackDto } from './api.ts';
import { subscribe } from './events.ts';
import { Canvas } from './canvas/Canvas.tsx';
import { NodePanel } from './panels/NodePanel.tsx';
import { FlowControls, type FlowView } from './flow/FlowControls.tsx';
import { PathsPanel } from './panels/PathsPanel.tsx';
import { SpecPanel } from './panels/SpecPanel.tsx';
import { itemsForNode } from './panels/spec-state.ts';

type LeftTab = 'spec' | 'steps' | 'reading';
const TABS: { id: LeftTab; label: string }[] = [
  { id: 'spec', label: 'Spec' }, { id: 'steps', label: 'Groups/steps' }, { id: 'reading', label: 'Reading path' },
];
const ORDERS: ReadingOrder[] = ['steps', 'spec', 'tests-first', 'by-pr'];
export const UNAUTHORISED = 'Not authorised — restart review-canvas serve';

export function App() {
  const [stack, setStack] = useState<StackDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState('stack');
  const [order, setOrder] = useState<ReadingOrder>('steps');
  const [stepThrough, setStepThrough] = useState(false);
  const [tab, setTab] = useState<LeftTab>('spec');
  const [selected, setSelected] = useState<string | null>(null);
  const [lit, setLit] = useState<Set<string> | null>(null);
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [pathPick, setPathPick] = useState<{ nodes: Set<string>; edges: Set<string> } | null>(null);
  const [view, setView] = useState<GraphView | null>(null);
  const [spec, setSpec] = useState<SpecViewDto>({ spec: null });

  useEffect(() => {
    getStack().then(setStack, (e: unknown) => setError(e instanceof ApiError && e.status === 401 ? UNAUTHORISED : String(e instanceof Error ? e.message : e)));
  }, []);
  useEffect(() => { getSpec().then(setSpec, () => { /* the spec panel reports its own errors */ }); }, []);
  useEffect(() => subscribe(() => { /* Tasks 5-8 react to annotation, question and selection events */ }), []);

  const pickReveal = useMemo(() => (pathPick ? [...pathPick.nodes] : undefined), [pathPick]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (stack === null) return <div className="placeholder">Loading…</div>;

  return (
    <div className="app">
      <header className="topbar">
        <span className="title">{stack.layers.at(-1)?.branch ?? 'stack'} (base {stack.base.branch})</span>
        <label>Layer
          <select value={layer} onChange={e => setLayer(e.target.value)}>
            <option value="stack">Whole stack</option>
            {stack.layers.map(l => <option key={l.index} value={`one:${l.index}`}>{`Layer ${l.index}: ${l.branch}`}</option>)}
            {stack.layers.map(l => <option key={`u${l.index}`} value={`upto:${l.index}`}>{`Up to layer ${l.index}`}</option>)}
          </select>
        </label>
        <label>Reading order
          <select value={order} onChange={e => setOrder(e.target.value as ReadingOrder)}>
            {ORDERS.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label><input type="checkbox" checked={stepThrough} onChange={e => setStepThrough(e.target.checked)} /> Step through</label>
      </header>
      <div className="body">
        <nav className="panel" aria-label="Left panel">
          <div className="tabs" role="tablist">
            {TABS.map(t => <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
          </div>
          {tab === 'spec'
            ? <SpecPanel onPick={setLit} highlight={selected ? itemsForNode(spec, selected) : []} />
            : <div className="placeholder">{TABS.find(t => t.id === tab)!.label} (coming soon)</div>}
        </nav>
        <main className="canvas"><Canvas layers={layer as LayersParam} onSelect={(id) => { setSelected(id); setPathPick(null); }} onView={setView}
          lit={flow?.lit ?? pathPick?.nodes ?? lit} litEdges={flow?.litEdges ?? pathPick?.edges ?? null} litTrust={flow?.litTrust ?? null} overlay={flow?.overlay ?? null}
          reveal={flow?.reveal ?? pickReveal} /></main>
        <aside className="panel right" aria-label="Node detail">{selected ? <>
          <NodePanel id={selected} />
          {selected.startsWith('sym:') && <>
            <FlowControls id={selected} onChange={setFlow} />
            <PathsPanel id={selected} view={view} onPick={(nodes, edges) => { setFlow(null); setPathPick({ nodes, edges }); }} />
          </>}
        </> : <div className="placeholder">Select a node to see its detail and diff.</div>}</aside>
      </div>
    </div>
  );
}
