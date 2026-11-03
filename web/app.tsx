import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, getScreen, getSpec, getStack, postSelect, type GraphView, type SpecViewDto, type Crumb, type LayersParam, type ReadingOrder, type StackDto } from './api.ts';
import { subscribe } from './events.ts';
import { applyEvent, emptyLive } from './live.ts';
import { GroupsPanel } from './panels/GroupsPanel.tsx';
import { ReadingPanel } from './panels/ReadingPanel.tsx';
import { Canvas } from './canvas/Canvas.tsx';
import { NodePanel } from './panels/NodePanel.tsx';
import { FlowControls, type FlowView } from './flow/FlowControls.tsx';
import { PathsPanel } from './panels/PathsPanel.tsx';
import { SpecPanel } from './panels/SpecPanel.tsx';
import { itemsForNode } from './panels/spec-state.ts';
import { useRoute } from './router.ts';
import { Rail, type RailPanel } from './shell/Rail.tsx';
import { TopBar } from './shell/TopBar.tsx';

type LeftTab = 'spec' | 'steps' | 'reading';
const TABS: { id: LeftTab; label: string }[] = [
  { id: 'spec', label: 'Spec' }, { id: 'steps', label: 'Groups/steps' }, { id: 'reading', label: 'Reading path' },
];
const ORDERS: ReadingOrder[] = ['steps', 'spec', 'tests-first', 'by-pr'];
export const UNAUTHORISED = 'Not authorised — restart review-canvas serve';

export function App() {
  const [stack, setStack] = useState<StackDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState<LayersParam>('stack');
  const [route, setRoute] = useRoute();
  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: 'root', label: 'All changes' }]);
  const [rail, setRail] = useState<RailPanel | null>(null);
  const [order, setOrder] = useState<ReadingOrder>('steps');
  const [stepThrough, setStepThrough] = useState(false);
  const [tab, setTab] = useState<LeftTab>('spec');
  const [selected, setSelected] = useState<string | null>(null);
  const [lit, setLit] = useState<Set<string> | null>(null);
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [pathPick, setPathPick] = useState<{ nodes: Set<string>; edges: Set<string> } | null>(null);
  const [view, setView] = useState<GraphView | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [live, setLive] = useState(emptyLive);
  const [connected, setConnected] = useState(false);
  const [stepLit, setStepLit] = useState<Set<string> | null>(null);
  const [fit, setFit] = useState<string[] | null>(null);
  const [spec, setSpec] = useState<SpecViewDto>({ spec: null });
  const [removed, setRemoved] = useState<string | null>(null); // id of the selected node when it exists only in base
  const [clearRev, setClearRev] = useState(0); // bumped to reset the panels' own pick state
  const [flowReset, setFlowReset] = useState(0); // bumped to unpress the flow buttons

  useEffect(() => {
    getStack().then(setStack, (e: unknown) => setError(e instanceof ApiError && e.status === 401 ? UNAUTHORISED : String(e instanceof Error ? e.message : e)));
  }, []);
  // Task 3 renders the screen itself; for now it only supplies the breadcrumb.
  useEffect(() => {
    let live = true;
    getScreen(route.at, layer, route.page).then((sc) => { if (live) setCrumbs(sc.crumbs); }, () => { if (live) setCrumbs([{ id: 'root', label: 'All changes' }]); });
    return () => { live = false; };
  }, [route.at, route.page, layer]);
  useEffect(() => { getSpec().then(setSpec, () => { /* the spec panel reports its own errors */ }); }, []);
  useEffect(() => subscribe((e) => { setLive((s) => applyEvent(s, e)); setConnected(true); }, setConnected), []);
  // Refetch the view and panels only after annotation events, coalescing bursts.
  useEffect(() => { const t = setTimeout(() => setRefresh(live.viewRev), 300); return () => clearTimeout(t); }, [live.viewRev]);
  // Step-through lives in the Groups tab, which stays selected while the mode is on.
  useEffect(() => { setLit(null); if (stepThrough) setTab('steps'); }, [stepThrough]);

  // Reading-path, group, step and path highlights are cleared together: lit, fit and a path pick.
  const clearHighlight = useCallback(() => {
    setLit(null); setFit(null); setPathPick(null); setClearRev((n) => n + 1);
  }, []);
  const hasHighlight = lit !== null || fit !== null || pathPick !== null;
  useEffect(() => {
    if (stepThrough) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') clearHighlight(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepThrough, clearHighlight]);

  const pickNode = useCallback((id: string) => { setSelected(id); setPathPick(null); }, []);
  // A panel item may be absent from the canvas (removed code): it still opens the detail panel.
  const openNode = useCallback((id: string) => {
    pickNode(id);
    postSelect([id]).catch(() => { /* selection is advisory */ });
  }, [pickNode]);
  const focus = useMemo(() => (selected ? new Set([selected]) : undefined), [selected]);
  const onFlow = useCallback((v: FlowView | null) => { setFlow(v); if (v) setPathPick(null); }, []);

  const pickReveal = useMemo(() => (pathPick ? [...pathPick.nodes] : undefined), [pathPick]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (stack === null) return <div className="placeholder">Loading…</div>;

  return (
    <div className="app">
      <TopBar crumbs={crumbs} onCrumb={(at) => setRoute({ at, page: 0 })} layers={layer} prs={stack.layers.map((l) => l.index)} onLayers={setLayer}
        stepBar={null} steps={stack.steps} onStart={() => setStepThrough(true)} onPrev={() => undefined} onNext={() => undefined} onExitSteps={() => setStepThrough(false)} />
      <div className="shell">
        <Rail open={rail} onOpen={setRail} />
        <div className="main"><div className="main-panel">
      <div className="legacy-bar">
        <label>Reading order
          <select value={order} onChange={e => setOrder(e.target.value as ReadingOrder)}>
            {ORDERS.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <span className={`rc-live${connected ? ' on' : ''}`} role="status" aria-label={connected ? 'live' : 'offline'} title={connected ? 'live' : 'offline'}>● {connected ? 'live' : 'offline'}</span>
        {hasHighlight && !stepThrough && <button onClick={clearHighlight}>Clear highlight</button>}
        <label><input type="checkbox" checked={stepThrough} onChange={e => setStepThrough(e.target.checked)} /> Step through</label>
      </div>
      <div className="body">
        <nav className="panel" aria-label="Left panel">
          <div className="tabs" role="tablist">
            {TABS.map(t => <button key={t.id} role="tab" aria-selected={tab === t.id} disabled={stepThrough && t.id !== 'steps'} onClick={() => { setTab(t.id); if (!stepThrough) clearHighlight(); }}>{t.label}</button>)}
          </div>
          {tab === 'spec' && <SpecPanel resetKey={clearRev} onPick={setLit} highlight={selected ? itemsForNode(spec, selected) : []} />}
          {tab === 'steps' && <GroupsPanel resetKey={clearRev} onOpen={openNode} rev={refresh} headSha={stack.head} view={view} stepThrough={stepThrough} onLit={stepThrough ? setStepLit : setLit} onFit={setFit} />}
          {tab === 'reading' && <ReadingPanel order={order} rev={refresh} resetKey={clearRev} onPick={(id, items) => {
            if (id === null) { setLit(null); setFit(null); return; }
            setLit(new Set(items)); setFit([id]); openNode(id);
          }} />}
        </nav>
        <main className="canvas"><Canvas layers={layer as LayersParam} selected={selected} focus={focus} onPaneClick={stepThrough ? undefined : clearHighlight} onSelect={pickNode} onView={setView}
          lit={flow?.lit ?? pathPick?.nodes ?? (stepThrough ? stepLit : null) ?? lit} fit={fit} refresh={refresh} litEdges={flow?.litEdges ?? pathPick?.edges ?? null} litTrust={flow?.litTrust ?? null} overlay={flow?.overlay ?? null}
          reveal={flow?.reveal ?? pickReveal ?? fit ?? undefined} /></main>
        <aside className="panel right" aria-label="Node detail">{selected ? <>
          <NodePanel id={selected} onLoaded={(n) => setRemoved(n.at === 'base' ? n.id : null)} />
          {selected.startsWith('sym:') && removed !== selected && <>
            <FlowControls id={selected} resetKey={flowReset} onChange={onFlow} />
            <PathsPanel id={selected} view={view} onPick={(nodes, edges) => { setFlow(null); setFlowReset((n) => n + 1); setPathPick({ nodes, edges }); }} />
          </>}
        </> : <div className="placeholder">Select a node to see its detail and diff.</div>}</aside>
      </div>
        </div></div>
      </div>
    </div>
  );
}
